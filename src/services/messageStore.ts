import {getContentType, normalizeMessageContent} from "baileys";
import type {Logger} from "pino";
import type {
  ConversationMessageSource,
  ConversationListQuery,
  ConversationMessageRecord,
  ConversationResult
} from "../types/domain.js";
import {SqliteRepository} from "./sqliteRepository.js";
import {JidMappingStore, isLidJid, isPnUserJid, normalizePnUserJid} from "./jidMappingStore.js";

const MAX_MESSAGES_PER_CHAT = 120;
const MAX_PREVIEW_LENGTH = 240;
const MAX_BEST_EFFORT_NAME_LENGTH = 120;

export interface MessageActivityPatch {
  jid: string;
  lastActivityAt: string;
  lastMessagePreview: string | null;
  lastMessageType: string;
  lastMessageFromMe: boolean;
  bestEffortDisplayName?: string | null;
}

export interface MessageUpsertResult {
  added: number;
  updated: number;
  totalMessages: number;
  latestActivities: MessageActivityPatch[];
  normalizedMessages: ConversationMessageRecord[];
}

export interface MessageUpsertOptions {
  lookupPnForLid?: (lid: string) => Promise<string | null>;
}

interface MessageStoreOptions {
  accountId: string;
  sqliteRepository: SqliteRepository;
  jidMappingStore?: JidMappingStore;
  logger: Logger;
  storeWriteMs: number;
}

export class MessageStore {
  private readonly messagesByChat = new Map<string, ConversationMessageRecord[]>();
  private loaded = false;
  private dirty = false;
  private flushTimer: NodeJS.Timeout | null = null;

  constructor(private readonly options: MessageStoreOptions) {}

  async load(): Promise<void> {
    if (this.loaded) {
      return;
    }

    const messages = await this.options.sqliteRepository.readMessages(this.options.accountId);
    const byChat = new Map<string, ConversationMessageRecord[]>();
    for (const item of messages) {
      const chatItems = byChat.get(item.chatJid) || [];
      chatItems.push(item);
      byChat.set(item.chatJid, chatItems);
    }

    for (const [chatJid, items] of byChat.entries()) {
      this.messagesByChat.set(
        chatJid,
        items
          .map((item) => ({...item}))
          .sort(compareMessagesAsc)
          .slice(-MAX_MESSAGES_PER_CHAT)
      );
    }

    this.loaded = true;
    this.options.logger.debug(
      {
        accountId: this.options.accountId,
        chats: this.messagesByChat.size,
        totalMessages: this.totalMessageCount()
      },
      "Loaded message store"
    );
  }

  listConversation(chatJid: string, query: ConversationListQuery): ConversationResult {
    const canonicalChatJid = this.options.jidMappingStore?.canonicalizeAnyJid(chatJid) || chatJid;
    const candidateChatJids = this.listConversationAliasJids(chatJid, canonicalChatJid);
    const mergedByMessageId = new Map<string, ConversationMessageRecord>();

    for (const candidateChatJid of candidateChatJids) {
      const items = this.messagesByChat.get(candidateChatJid) || [];
      for (const item of items) {
        const normalizedItem: ConversationMessageRecord = {
          ...item,
          chatJid: canonicalChatJid
        };
        const previous = mergedByMessageId.get(item.messageId);
        if (!previous) {
          mergedByMessageId.set(item.messageId, normalizedItem);
          continue;
        }

        mergedByMessageId.set(item.messageId, mergeConversationMessage(previous, normalizedItem));
      }
    }

    const items = [...mergedByMessageId.values()].sort(compareMessagesAsc);
    const total = items.length;
    const start = Math.max(0, total - query.limit);
    const slice = items.slice(start).map((item) => ({...item}));

    return {
      chatJid: canonicalChatJid,
      items: slice,
      page: {
        limit: query.limit,
        total,
        hasMore: start > 0
      }
    };
  }

  async upsertRawMessages(
    rawMessages: unknown[],
    source: ConversationMessageSource,
    options: MessageUpsertOptions = {}
  ): Promise<MessageUpsertResult> {
    if (!this.loaded) {
      await this.load();
    }

    let added = 0;
    let updated = 0;
    let mergedAliases = false;
    const latestByChat = new Map<string, MessageActivityPatch>();
    const lookupCache = new Map<string, string | null>();
    const normalizedMessages: ConversationMessageRecord[] = [];

    for (const rawMessage of rawMessages) {
      const parsed = normalizeConversationMessage(this.options.accountId, rawMessage, source);
      if (!parsed) {
        continue;
      }

      this.learnMappingsFromMessageKey(rawMessage);

      const originalChatJid = parsed.chatJid;
      parsed.chatJid = await this.canonicalizeWithMapping(parsed.chatJid, options.lookupPnForLid, lookupCache);
      if (parsed.senderJid) {
        parsed.senderJid = await this.canonicalizeWithMapping(parsed.senderJid, options.lookupPnForLid, lookupCache);
      }
      if (parsed.chatJid !== originalChatJid) {
        mergedAliases = this.mergeChatBuckets(originalChatJid, parsed.chatJid) || mergedAliases;
      }

      const bestEffortDisplayName = extractBestEffortSenderName(rawMessage, {
        chatJid: parsed.chatJid,
        fromMe: parsed.fromMe
      });

      const list = this.messagesByChat.get(parsed.chatJid) || [];
      const existingIndex = list.findIndex((item) => item.messageId === parsed.messageId);
      if (existingIndex >= 0) {
        list[existingIndex] = mergeConversationMessage(list[existingIndex], parsed);
        updated += 1;
      } else {
        list.push(parsed);
        added += 1;
      }

      list.sort(compareMessagesAsc);
      if (list.length > MAX_MESSAGES_PER_CHAT) {
        list.splice(0, list.length - MAX_MESSAGES_PER_CHAT);
      }
      this.messagesByChat.set(parsed.chatJid, list);
      const normalizedMessage = list.find((item) => item.messageId === parsed.messageId) || parsed;
      normalizedMessages.push({...normalizedMessage});

      const prev = latestByChat.get(parsed.chatJid);
      if (!prev) {
        latestByChat.set(parsed.chatJid, {
          jid: parsed.chatJid,
          lastActivityAt: parsed.timestamp,
          lastMessagePreview: parsed.text,
          lastMessageType: parsed.messageType,
          lastMessageFromMe: parsed.fromMe,
          ...(bestEffortDisplayName ? {bestEffortDisplayName} : {})
        });
        continue;
      }

      if (Date.parse(parsed.timestamp) >= Date.parse(prev.lastActivityAt)) {
        const nextBestEffortDisplayName = bestEffortDisplayName ?? prev.bestEffortDisplayName;
        latestByChat.set(parsed.chatJid, {
          jid: parsed.chatJid,
          lastActivityAt: parsed.timestamp,
          lastMessagePreview: parsed.text,
          lastMessageType: parsed.messageType,
          lastMessageFromMe: parsed.fromMe,
          ...(nextBestEffortDisplayName ? {bestEffortDisplayName: nextBestEffortDisplayName} : {})
        });
        continue;
      }

      if (bestEffortDisplayName && !prev.bestEffortDisplayName) {
        latestByChat.set(parsed.chatJid, {...prev, bestEffortDisplayName});
      }
    }

    if (added > 0 || updated > 0 || mergedAliases) {
      this.dirty = true;
      this.scheduleFlush();
    }

    return {
      added,
      updated,
      totalMessages: this.totalMessageCount(),
      latestActivities: [...latestByChat.values()],
      normalizedMessages
    };
  }

  async flush(): Promise<number> {
    if (!this.loaded) {
      await this.load();
    }

    if (!this.dirty) {
      return this.totalMessageCount();
    }

    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }

    const messages: ConversationMessageRecord[] = [];
    for (const [chatJid, items] of this.messagesByChat.entries()) {
      for (const item of items) {
        messages.push({...item, chatJid});
      }
    }

    await this.options.sqliteRepository.replaceMessagesSnapshot(this.options.accountId, messages);
    this.dirty = false;
    this.options.logger.debug(
      {
        accountId: this.options.accountId,
        chats: this.messagesByChat.size,
        totalMessages: this.totalMessageCount()
      },
      "Flushed message store"
    );
    return this.totalMessageCount();
  }

  clear(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }

    this.messagesByChat.clear();
    this.loaded = true;
    this.dirty = false;
  }

  dispose(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
  }

  private scheduleFlush(): void {
    if (this.flushTimer) {
      return;
    }

    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      void this.flush().catch((error) => {
        this.options.logger.error({err: error, accountId: this.options.accountId}, "Failed to flush messages");
      });
    }, this.options.storeWriteMs);
  }

  private totalMessageCount(): number {
    let total = 0;
    for (const items of this.messagesByChat.values()) {
      total += items.length;
    }

    return total;
  }

  private listConversationAliasJids(inputChatJid: string, canonicalChatJid: string): string[] {
    const values = new Set<string>();
    values.add(canonicalChatJid);
    values.add(inputChatJid);

    if (this.options.jidMappingStore && isPnUserJid(canonicalChatJid)) {
      for (const lid of this.options.jidMappingStore.getLidsForPn(canonicalChatJid)) {
        values.add(lid);
      }
    }

    return [...values];
  }

  private learnMappingsFromMessageKey(rawMessage: unknown): void {
    const mappingStore = this.options.jidMappingStore;
    if (!mappingStore || !rawMessage || typeof rawMessage !== "object") {
      return;
    }

    const key = (rawMessage as {key?: Record<string, unknown>}).key;
    if (!key || typeof key !== "object") {
      return;
    }

    const remoteJid = asTrimmedString(key.remoteJid);
    const remoteJidAlt = asTrimmedString(key.remoteJidAlt);
    if (remoteJid && isLidJid(remoteJid) && remoteJidAlt) {
      mappingStore.rememberPair(remoteJid, remoteJidAlt, "message_key_alt");
    }

    const participant = asTrimmedString(key.participant);
    const participantAlt = asTrimmedString(key.participantAlt);
    if (participant && isLidJid(participant) && participantAlt) {
      mappingStore.rememberPair(participant, participantAlt, "message_key_alt");
    }
  }

  private async canonicalizeWithMapping(
    jid: string,
    lookupPnForLid: MessageUpsertOptions["lookupPnForLid"],
    lookupCache: Map<string, string | null>
  ): Promise<string> {
    const mappingStore = this.options.jidMappingStore;
    const canonical = mappingStore?.canonicalizeAnyJid(jid) || jid;
    if (!mappingStore || !lookupPnForLid || !isLidJid(canonical)) {
      return canonical;
    }

    const cachedLookup = lookupCache.get(canonical);
    if (typeof cachedLookup !== "undefined") {
      if (cachedLookup) {
        mappingStore.rememberPair(canonical, cachedLookup, "signal_repository");
        return mappingStore.canonicalizeAnyJid(canonical);
      }
      return canonical;
    }

    const resolvedPn = await lookupPnForLid(canonical);
    const normalizedResolvedPn = resolvedPn ? normalizePnUserJid(resolvedPn) : null;
    lookupCache.set(canonical, normalizedResolvedPn);
    if (!normalizedResolvedPn) {
      return canonical;
    }

    mappingStore.rememberPair(canonical, normalizedResolvedPn, "signal_repository");
    return mappingStore.canonicalizeAnyJid(canonical);
  }

  private mergeChatBuckets(sourceChatJid: string, targetChatJid: string): boolean {
    if (!sourceChatJid || !targetChatJid || sourceChatJid === targetChatJid) {
      return false;
    }

    const source = this.messagesByChat.get(sourceChatJid);
    if (!source || source.length === 0) {
      return false;
    }

    const target = this.messagesByChat.get(targetChatJid) || [];
    const byMessageId = new Map<string, ConversationMessageRecord>();

    for (const item of target) {
      byMessageId.set(item.messageId, {...item});
    }

    for (const item of source) {
      const nextItem: ConversationMessageRecord = {...item, chatJid: targetChatJid};
      const previous = byMessageId.get(nextItem.messageId);
      byMessageId.set(nextItem.messageId, previous ? mergeConversationMessage(previous, nextItem) : nextItem);
    }

    const merged = [...byMessageId.values()].sort(compareMessagesAsc).slice(-MAX_MESSAGES_PER_CHAT);
    this.messagesByChat.set(targetChatJid, merged);
    this.messagesByChat.delete(sourceChatJid);
    return true;
  }
}

function mergeConversationMessage(
  existing: ConversationMessageRecord,
  incoming: ConversationMessageRecord
): ConversationMessageRecord {
  return {
    ...existing,
    ...incoming,
    text: incoming.text ?? existing.text,
    senderJid: incoming.senderJid ?? existing.senderJid
  };
}

function compareMessagesAsc(a: ConversationMessageRecord, b: ConversationMessageRecord): number {
  const delta = Date.parse(a.timestamp) - Date.parse(b.timestamp);
  if (delta !== 0) {
    return delta;
  }

  return a.messageId.localeCompare(b.messageId);
}

function normalizeConversationMessage(
  accountId: string,
  rawMessage: unknown,
  source: ConversationMessageSource
): ConversationMessageRecord | null {
  if (!rawMessage || typeof rawMessage !== "object") {
    return null;
  }

  const raw = rawMessage as Record<string, any>;
  const key = raw.key as Record<string, any> | undefined;
  const messageId = typeof key?.id === "string" ? key.id : null;
  const chatJid = typeof key?.remoteJid === "string" ? key.remoteJid : null;
  const fromMe = Boolean(key?.fromMe);

  if (!messageId || !chatJid || chatJid.endsWith("@broadcast")) {
    return null;
  }

  const timestamp = extractTimestampIso(raw.messageTimestamp);
  if (!timestamp) {
    return null;
  }

  const senderJid =
    typeof key?.participant === "string" && key.participant
      ? key.participant
      : fromMe
        ? null
        : chatJid;

  const preview = extractMessagePreview(raw.message);

  return {
    accountId,
    chatJid,
    messageId,
    senderJid,
    fromMe,
    timestamp,
    text: preview.text,
    messageType: preview.messageType,
    source
  };
}

function extractBestEffortSenderName(
  rawMessage: unknown,
  context: {chatJid: string; fromMe: boolean}
): string | null {
  if (context.fromMe || !context.chatJid.endsWith("@s.whatsapp.net")) {
    return null;
  }

  if (!rawMessage || typeof rawMessage !== "object") {
    return null;
  }

  const raw = rawMessage as Record<string, unknown>;
  const candidates = [raw.pushName, raw.verifiedBizName, raw.verifiedName, raw.notify];

  for (const candidate of candidates) {
    const normalized = normalizeBestEffortSenderName(candidate, context.chatJid);
    if (normalized) {
      return normalized;
    }
  }

  return null;
}

function normalizeBestEffortSenderName(value: unknown, chatJid: string): string | null {
  const candidate = asTrimmedString(value);
  if (!candidate) {
    return null;
  }

  if (candidate.length > MAX_BEST_EFFORT_NAME_LENGTH) {
    return null;
  }

  if (/^\d+$/.test(candidate)) {
    return null;
  }

  const lower = candidate.toLowerCase();
  if (lower.includes("@s.whatsapp.net") || lower.includes("@g.us")) {
    return null;
  }

  const chatLocalPart = chatJid.split("@")[0]?.trim().toLowerCase();
  if (chatLocalPart && lower === chatLocalPart) {
    return null;
  }

  return candidate;
}

function extractTimestampIso(value: unknown): string | null {
  const numeric = toNumericTimestamp(value);
  if (!numeric) {
    return null;
  }

  const ms = numeric > 1_000_000_000_000 ? numeric : numeric * 1000;
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function toNumericTimestamp(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }

  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }

  if (value && typeof value === "object") {
    const maybeLong = value as {toNumber?: () => number; low?: number; high?: number; unsigned?: boolean};
    if (typeof maybeLong.toNumber === "function") {
      const parsed = maybeLong.toNumber();
      return Number.isFinite(parsed) ? parsed : null;
    }

    if (typeof maybeLong.low === "number") {
      return maybeLong.low;
    }
  }

  return null;
}

function extractMessagePreview(message: unknown): {text: string | null; messageType: string} {
  const content = normalizeMessageContent((message ?? null) as any);
  const messageType = getContentType(content as any) || "unknown";

  if (!content || typeof content !== "object") {
    return {text: null, messageType};
  }

  const c = content as Record<string, any>;
  let text: string | null = null;

  switch (messageType) {
    case "conversation":
      text = asTrimmedString(c.conversation);
      break;
    case "extendedTextMessage":
      text = asTrimmedString(c.extendedTextMessage?.text);
      break;
    case "imageMessage":
    case "videoMessage":
      text = asTrimmedString(c[messageType]?.caption) || `[${labelForType(messageType)}]`;
      break;
    case "documentMessage":
      text = asTrimmedString(c.documentMessage?.caption)
        || asTrimmedString(c.documentMessage?.fileName)
        || "[Document]";
      break;
    case "audioMessage":
      text = "[Audio]";
      break;
    case "stickerMessage":
      text = "[Sticker]";
      break;
    case "contactMessage":
      text = asTrimmedString(c.contactMessage?.displayName) || "[Contact]";
      break;
    case "contactsArrayMessage":
      text = "[Contacts]";
      break;
    case "locationMessage":
    case "liveLocationMessage":
      text = "[Location]";
      break;
    case "reactionMessage":
      text = asTrimmedString(c.reactionMessage?.text) || "[Reaction]";
      break;
    case "buttonsResponseMessage":
      text = asTrimmedString(c.buttonsResponseMessage?.selectedDisplayText) || "[Button reply]";
      break;
    case "listResponseMessage":
      text = asTrimmedString(c.listResponseMessage?.title)
        || asTrimmedString(c.listResponseMessage?.singleSelectReply?.selectedRowId)
        || "[List reply]";
      break;
    case "protocolMessage":
      text = "[System]";
      break;
    default:
      text = `[${labelForType(messageType)}]`;
      break;
  }

  return {
    text: text ? truncatePreview(text) : null,
    messageType
  };
}

function labelForType(messageType: string): string {
  return messageType.replace(/Message$/, "").replace(/([A-Z])/g, " $1").trim() || "Message";
}

function truncatePreview(value: string): string {
  if (value.length <= MAX_PREVIEW_LENGTH) {
    return value;
  }

  return `${value.slice(0, MAX_PREVIEW_LENGTH - 3)}...`;
}

function asTrimmedString(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }

  const trimmed = value.trim();
  return trimmed || null;
}
