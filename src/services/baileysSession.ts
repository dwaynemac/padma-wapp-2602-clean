import "../runtime/polyfills.js";
import crypto from "node:crypto";
import pino, {type Logger} from "pino";
import makeWASocket, {
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
  useMultiFileAuthState
} from "baileys";
import {Boom} from "@hapi/boom";
import type {AppConfig} from "../config.js";
import {AppError} from "../errors.js";
import type {
  AccountStatus,
  ContactCheckResult,
  ContactAvatarQuality,
  ContactAvatarResult,
  ContactListQuery,
  ContactListResult,
  ContactRecord,
  ContactWithTagsResult,
  ConversationMessageRecord,
  ConversationMessageSource,
  ConversationListQuery,
  ConversationResult,
  SendTextMessageInput,
  SyncRunStatus
} from "../types/domain.js";
import {nowIso, sleep} from "../utils/time.js";
import {ContactStore} from "./contactStore.js";
import {AuthFileRepository} from "./authFileRepository.js";
import {JidMappingStore, isLidJid, isPnUserJid} from "./jidMappingStore.js";
import {LabelStore} from "./labelStore.js";
import {MessageStore} from "./messageStore.js";
import {generateQrDataUrl} from "./qrService.js";
import {SqliteRepository} from "./sqliteRepository.js";

type WaVersionInfo = {
  version: number[];
  source: "wa-web" | "baileys" | "default";
  isLatest?: boolean;
};

type ConnectOptions = {
  preserveReconnectAttempts?: boolean;
};

type SocketProfile = {
  browser: [string, string, string];
  syncFullHistory: boolean;
};

let waVersionPromise: Promise<WaVersionInfo> | null = null;
const APP_STATE_PATCH_NAMES = [
  "critical_block",
  "critical_unblock_low",
  "regular",
  "regular_high",
  "regular_low"
] as const;

export interface SyncTriggerResult {
  httpStatus: 200 | 202;
  sync: SyncRunStatus;
  account: AccountStatus;
}

interface BaileysSessionOptions {
  accountId: string;
  authDir: string;
  config: AppConfig;
  logger: Logger;
  authFileRepository: AuthFileRepository;
  sqliteRepository: SqliteRepository;
  jidMappingStore: JidMappingStore;
  contactStore: ContactStore;
  messageStore: MessageStore;
  labelStore: LabelStore;
}

export class BaileysSession {
  private socket: any | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private reconnectAttempts = 0;
  private manualDisconnect = false;
  private activeSyncPromise: Promise<SyncRunStatus> | null = null;
  private contactEventsObserved = 0;
  private lastContactEventAtMs: number | null = null;
  private initialized = false;
  private disposed = false;
  private persistPromise: Promise<void> = Promise.resolve();
  private syncGeneration = 0;
  private status: AccountStatus;

  constructor(private readonly options: BaileysSessionOptions) {
    const now = nowIso();
    this.status = {
      accountId: options.accountId,
      createdAt: now,
      connectionState: "idle",
      isConnected: false,
      qr: null,
      qrDataUrl: null,
      qrUpdatedAt: null,
      lastConnectedAt: null,
      lastDisconnectedAt: null,
      lastError: null,
      contactCount: 0,
      sync: emptySyncStatus(),
      updatedAt: now
    };
  }

  async initialize(): Promise<void> {
    if (this.initialized) {
      return;
    }

    await this.options.jidMappingStore.load();
    await this.options.contactStore.load();
    await this.options.messageStore.load();
    await this.options.labelStore.load();
    this.status.contactCount = this.options.contactStore.count();

    const persisted = await this.options.sqliteRepository.readAccountStatus(this.options.accountId);
    if (persisted) {
      this.status = {
        ...persisted,
        connectionState:
          persisted.connectionState === "logged_out" ? "logged_out" : "idle",
        isConnected: false,
        qr: null,
        qrDataUrl: null,
        qrUpdatedAt: null,
        contactCount: this.options.contactStore.count(),
        updatedAt: nowIso()
      };
    } else {
      await this.persistState();
    }

    this.initialized = true;
    this.options.logger.debug({accountId: this.options.accountId}, "Initialized Baileys session");
  }

  getStatus(): AccountStatus {
    return {
      ...this.status,
      sync: {...this.status.sync}
    };
  }

  async connect(options: ConnectOptions = {}): Promise<AccountStatus> {
    await this.initialize();
    if (this.disposed) {
      throw new AppError(500, "INTERNAL_ERROR", "Session is disposed");
    }

    if (this.socket && ["connecting", "qr", "open"].includes(this.status.connectionState)) {
      return this.getStatus();
    }

    this.manualDisconnect = false;
    this.clearReconnectTimer();
    if (!options.preserveReconnectAttempts) {
      this.reconnectAttempts = 0;
    }
    await this.patchStatus({
      connectionState: "connecting",
      isConnected: false,
      lastError: null
    });

    const {state, saveCreds} = await useMultiFileAuthState(this.options.authDir);
    const waVersion = await getSocketVersion(this.options.logger);
    const baileyLibLogger = this.options.config.logBaileysEvents
      ? this.options.logger.child({component: "baileys-lib", accountId: this.options.accountId})
      : pino({level: "silent"});

    const socketProfile = socketProfileForAuthState(state);
    const sock = makeWASocket({
      auth: state as any,
      version: waVersion.version as [number, number, number],
      browser: socketProfile.browser,
      syncFullHistory: socketProfile.syncFullHistory,
      markOnlineOnConnect: false,
      printQRInTerminal: false,
      logger: baileyLibLogger as any
    });

    this.socket = sock;
    this.bindSocketEvents(sock, saveCreds);
    this.options.logger.info({accountId: this.options.accountId}, "Started WhatsApp socket connection");
    return this.getStatus();
  }

  async disconnect(): Promise<AccountStatus> {
    await this.initialize();
    this.manualDisconnect = true;
    this.clearReconnectTimer();
    this.reconnectAttempts = 0;
    const socket = this.socket;
    this.socket = null;

    if (socket?.end) {
      try {
        socket.end(new Error("Manual disconnect"));
      } catch (error) {
        this.options.logger.warn({err: error, accountId: this.options.accountId}, "Socket end failed during disconnect");
      }
    }

    await this.patchStatus({
      connectionState: "close",
      isConnected: false,
      qr: null,
      qrDataUrl: null,
      qrUpdatedAt: null,
      lastDisconnectedAt: nowIso()
    });

    return this.getStatus();
  }

  async logout(): Promise<AccountStatus> {
    await this.initialize();
    this.manualDisconnect = true;
    this.clearReconnectTimer();
    this.reconnectAttempts = 0;
    const socket = this.socket;
    this.socket = null;

    try {
      if (socket?.logout) {
        await socket.logout();
      }
    } catch (error) {
      this.options.logger.warn({err: error, accountId: this.options.accountId}, "Socket logout failed");
    }

    try {
      if (socket?.end) {
        socket.end(new Error("Manual logout"));
      }
    } catch {
      // ignore end errors during logout
    }

    await this.options.authFileRepository.removeDirectory(this.options.authDir);
    await this.options.authFileRepository.ensureDirectory(this.options.authDir);

    await this.patchStatus({
      connectionState: "logged_out",
      isConnected: false,
      qr: null,
      qrDataUrl: null,
      qrUpdatedAt: null,
      lastDisconnectedAt: nowIso(),
      lastError: null
    });

    this.options.logger.info({accountId: this.options.accountId}, "Logged out WhatsApp account");
    return this.getStatus();
  }

  async clearData(): Promise<AccountStatus> {
    await this.initialize();

    await this.options.sqliteRepository.clearAccountData(this.options.accountId);
    this.syncGeneration += 1;
    this.activeSyncPromise = null;
    this.options.contactStore.clear();
    this.options.messageStore.clear();
    this.options.labelStore.clear();
    this.options.jidMappingStore.clear();

    await this.patchStatus({
      contactCount: 0,
      sync: emptySyncStatus()
    });

    this.options.logger.info({accountId: this.options.accountId}, "Cleared cached WhatsApp account data");
    return this.getStatus();
  }

  async syncContacts(): Promise<SyncTriggerResult> {
    await this.initialize();
    if (!this.status.isConnected) {
      throw new AppError(409, "NOT_CONNECTED", "Account is not connected");
    }

    await this.requestAppStateContactResync();
    const syncPromise = this.ensureSyncRun();
    const result = await Promise.race([
      syncPromise.then((sync) => ({kind: "done" as const, sync})),
      sleep(this.options.config.syncTimeoutMs).then(() => ({kind: "timeout" as const}))
    ]);

    if (result.kind === "done") {
      return {
        httpStatus: 200,
        sync: result.sync,
        account: this.getStatus()
      };
    }

    return {
      httpStatus: 202,
      sync: {...this.status.sync},
      account: this.getStatus()
    };
  }

  listContacts(query: ContactListQuery): ContactListResult {
    return this.options.contactStore.list(query);
  }

  getContact(jid: string): ContactRecord | null {
    return this.options.contactStore.get(jid);
  }

  getContactWithTags(jid: string): ContactWithTagsResult | null {
    const contact = this.options.contactStore.get(jid);
    if (!contact) {
      return null;
    }

    const tagLookupJids = collectTagLookupJids(contact.jid, this.options.jidMappingStore);
    const tags = this.options.labelStore.listTagsForChatJids(tagLookupJids);
    return {item: contact, tags};
  }

  async checkContactOnWhatsApp(jid: string): Promise<ContactCheckResult> {
    await this.initialize();

    if (!this.status.isConnected) {
      throw new AppError(409, "NOT_CONNECTED", "Account is not connected");
    }

    const socket = this.socket;
    if (!socket?.onWhatsApp) {
      throw new AppError(409, "NOT_CONNECTED", "Account is not connected");
    }

    const response = await socket.onWhatsApp(jid);
    const result = Array.isArray(response) ? response[0] : null;
    const exists = result?.exists === true;
    const canonicalJid = typeof result?.jid === "string" && result.jid.length > 0 ? result.jid : exists ? jid : null;

    this.options.logger.debug(
      {accountId: this.options.accountId, jid, exists, canonicalJid},
      "Checked whether JID exists on WhatsApp"
    );

    return {
      exists,
      jid: canonicalJid
    };
  }

  async getContactAvatar(jid: string, quality: ContactAvatarQuality): Promise<ContactAvatarResult | null> {
    await this.initialize();

    if (!this.status.isConnected) {
      throw new AppError(409, "NOT_CONNECTED", "Account is not connected");
    }

    const contact = this.options.contactStore.get(jid);
    if (!contact) {
      return null;
    }

    const socket = this.socket;
    if (!socket?.profilePictureUrl) {
      throw new AppError(409, "NOT_CONNECTED", "Account is not connected");
    }

    const canonicalJid = contact.jid;
    const fetchedAt = nowIso();

    try {
      const avatarUrlRaw =
        quality === "high"
          ? await socket.profilePictureUrl(canonicalJid, "image")
          : await socket.profilePictureUrl(canonicalJid);

      return {
        jid: canonicalJid,
        quality,
        avatarUrl: normalizeAvatarUrl(avatarUrlRaw),
        fetchedAt
      };
    } catch (error) {
      if (isUnavailableProfilePictureError(error)) {
        this.options.logger.debug(
          {err: error, accountId: this.options.accountId, jid: canonicalJid, quality},
          "Profile picture unavailable for contact"
        );
        return {
          jid: canonicalJid,
          quality,
          avatarUrl: null,
          fetchedAt
        };
      }

      throw error;
    }
  }

  listConversation(jid: string, query: ConversationListQuery): ConversationResult {
    return this.options.messageStore.listConversation(jid, query);
  }

  async sendTextMessage(jid: string, input: SendTextMessageInput): Promise<ConversationMessageRecord> {
    await this.initialize();

    const text = normalizeOutboundText(input?.text);
    if (!this.status.isConnected) {
      throw new AppError(409, "NOT_CONNECTED", "Account is not connected");
    }

    const socket = this.socket;
    if (!socket?.sendMessage) {
      throw new AppError(409, "NOT_CONNECTED", "Account is not connected");
    }

    const chatJid = this.resolveMessageTargetJid(jid);
    const sentMessage = await socket.sendMessage(chatJid, {text});
    const rawMessage = normalizeSentRawMessage(sentMessage, chatJid, text);
    const result = await this.upsertMessages("api_send", "messages.api_send", [rawMessage]);
    const normalizedMessage = result.normalizedMessages.find((item) => item.messageId === rawMessage.key.id);

    if (!normalizedMessage) {
      throw new AppError(500, "INTERNAL_ERROR", "Sent message could not be normalized");
    }

    this.options.logger.info(
      {accountId: this.options.accountId, jid, chatJid: normalizedMessage.chatJid, messageId: normalizedMessage.messageId},
      "Accepted outbound text message"
    );

    return normalizedMessage;
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.clearReconnectTimer();
    await this.disconnect();
    await this.options.jidMappingStore.flush().catch(() => undefined);
    await this.options.messageStore.flush().catch(() => undefined);
    await this.options.labelStore.flush().catch(() => undefined);
    this.options.jidMappingStore.dispose();
    this.options.contactStore.dispose();
    this.options.messageStore.dispose();
    this.options.labelStore.dispose();
  }

  private ensureSyncRun(): Promise<SyncRunStatus> {
    if (!this.activeSyncPromise) {
      const syncGeneration = this.syncGeneration;
      const syncPromise = this.performSyncRun(syncGeneration)
        .catch(async (error) => {
          if (!this.isCurrentSyncGeneration(syncGeneration)) {
            return emptySyncStatus();
          }

          const completedAt = nowIso();
          const startedAt = this.status.sync.startedAt;
          const startMs = startedAt ? Date.parse(startedAt) : Date.now();
          const sync: SyncRunStatus = {
            ...this.status.sync,
            status: "failed",
            completedAt,
            durationMs: Date.now() - startMs,
            error: error instanceof Error ? error.message : "Unknown sync error"
          };
          await this.patchStatus({sync});
          throw error;
        })
        .finally(() => {
          if (this.activeSyncPromise === syncPromise) {
            this.activeSyncPromise = null;
          }
        });

      this.activeSyncPromise = syncPromise;
    }

    return this.activeSyncPromise;
  }

  private async performSyncRun(syncGeneration: number): Promise<SyncRunStatus> {
    const syncRunId = crypto.randomUUID();
    const startedAt = nowIso();
    const startMs = Date.now();
    const baselineEvents = this.contactEventsObserved;
    let quietSinceMs = Date.now();

    if (!this.isCurrentSyncGeneration(syncGeneration)) {
      return emptySyncStatus();
    }

    await this.patchStatus({
      sync: {
        syncRunId,
        status: "running",
        startedAt,
        completedAt: null,
        durationMs: null,
        contactsWritten: this.options.contactStore.count(),
        eventsObserved: 0,
        error: null
      }
    });

    this.options.logger.info({accountId: this.options.accountId, syncRunId}, "Starting contact sync run");

    while (!this.disposed) {
      if (!this.isCurrentSyncGeneration(syncGeneration)) {
        return emptySyncStatus();
      }

      const observed = this.contactEventsObserved;
      if (observed > baselineEvents) {
        quietSinceMs = this.lastContactEventAtMs ?? Date.now();
      }

      const contactsWritten = await this.options.contactStore.flush();
      if (!this.isCurrentSyncGeneration(syncGeneration)) {
        return emptySyncStatus();
      }

      const quietForMs = Date.now() - quietSinceMs;
      const eventsObserved = this.contactEventsObserved - baselineEvents;

      await this.patchStatus({
        sync: {
          ...this.status.sync,
          syncRunId,
          status: "running",
          startedAt,
          completedAt: null,
          durationMs: Date.now() - startMs,
          contactsWritten,
          eventsObserved,
          error: null
        }
      });

      if (!this.options.contactStore.isDirty() && quietForMs >= this.options.config.syncQuietWindowMs) {
        break;
      }

      await sleep(250);
    }

    if (!this.isCurrentSyncGeneration(syncGeneration)) {
      return emptySyncStatus();
    }

    const finalContactsWritten = await this.options.contactStore.flush();
    if (!this.isCurrentSyncGeneration(syncGeneration)) {
      return emptySyncStatus();
    }

    await this.options.jidMappingStore.flush().catch((error) => {
      this.options.logger.warn({err: error, accountId: this.options.accountId}, "Failed to flush JID mapping store at sync completion");
    });
    await this.options.messageStore.flush().catch((error) => {
      this.options.logger.warn({err: error, accountId: this.options.accountId}, "Failed to flush message store at sync completion");
    });
    await this.options.labelStore.flush().catch((error) => {
      this.options.logger.warn({err: error, accountId: this.options.accountId}, "Failed to flush label store at sync completion");
    });
    const sync: SyncRunStatus = {
      syncRunId,
      status: "completed",
      startedAt,
      completedAt: nowIso(),
      durationMs: Date.now() - startMs,
      contactsWritten: finalContactsWritten,
      eventsObserved: this.contactEventsObserved - baselineEvents,
      error: null
    };

    if (!this.isCurrentSyncGeneration(syncGeneration)) {
      return emptySyncStatus();
    }

    await this.patchStatus({sync, contactCount: this.options.contactStore.count()});
    this.options.logger.info(
      {
        accountId: this.options.accountId,
        syncRunId,
        durationMs: sync.durationMs,
        eventsObserved: sync.eventsObserved,
        contactsWritten: sync.contactsWritten
      },
      "Completed contact sync run"
    );

    return sync;
  }

  private bindSocketEvents(sock: any, saveCreds: () => Promise<void>): void {
    sock.ev.on("creds.update", () => {
      void saveCreds()
        .then(() => {
          this.options.logger.debug({accountId: this.options.accountId}, "Saved Baileys credentials");
        })
        .catch((error) => {
          this.options.logger.error({err: error, accountId: this.options.accountId}, "Failed to save Baileys credentials");
        });
    });

    sock.ev.on("connection.update", (update: any) => {
      void this.handleConnectionUpdate(sock, update);
    });

    sock.ev.on("messaging-history.set", (event: any) => {
      void this.handleHistorySyncEvent(event);
    });

    sock.ev.on("messages.upsert", (event: any) => {
      void this.handleMessagesUpsertEvent(event);
    });

    sock.ev.on("lid-mapping.update", (event: {lid?: string; pn?: string}) => {
      this.handleLidMappingUpdateEvent(event);
    });

    sock.ev.on("contacts.upsert", (contacts: any[]) => {
      void this.handleContactsEvent("contacts_upsert", "contacts.upsert", contacts);
    });

    sock.ev.on("contacts.update", (contacts: any[]) => {
      void this.handleContactsEvent("contacts_update", "contacts.update", contacts);
    });

    sock.ev.on("labels.edit", (label: unknown) => {
      this.handleLabelsEditEvent(label);
    });

    sock.ev.on("labels.association", (event: unknown) => {
      this.handleLabelsAssociationEvent(event);
    });
  }

  private async handleConnectionUpdate(sock: any, update: any): Promise<void> {
    if (sock !== this.socket) {
      return;
    }

    const {connection, lastDisconnect, qr} = update ?? {};
    if (this.options.config.logBaileysEvents) {
      const payload = this.options.config.logBaileysEventPayloads
        ? update
        : {
            connection,
            hasQr: Boolean(qr),
            receivedPendingNotifications: update?.receivedPendingNotifications
          };
      this.options.logger.debug(
        {accountId: this.options.accountId, eventName: "connection.update", payload},
        "Baileys connection update"
      );
    }

    if (typeof qr === "string" && qr.length > 0) {
      let qrDataUrl: string | null = null;
      try {
        qrDataUrl = await generateQrDataUrl(qr);
      } catch (error) {
        this.options.logger.warn({err: error, accountId: this.options.accountId}, "Failed to generate QR image");
      }

      await this.patchStatus({
        connectionState: "qr",
        isConnected: false,
        qr,
        qrDataUrl,
        qrUpdatedAt: nowIso()
      });

      this.options.logger.info(
        {accountId: this.options.accountId, qrPresent: true, qrLength: qr.length},
        "QR code updated for pairing"
      );
    }

    if (connection === "connecting") {
      await this.patchStatus({
        connectionState: "connecting",
        isConnected: false
      });
      return;
    }

    if (connection === "open") {
      this.reconnectAttempts = 0;
      await this.patchStatus({
        connectionState: "open",
        isConnected: true,
        qr: null,
        qrDataUrl: null,
        qrUpdatedAt: null,
        lastConnectedAt: nowIso(),
        lastError: null
      });
      this.options.logger.info({accountId: this.options.accountId}, "WhatsApp connection opened");
      return;
    }

    if (connection === "close") {
      const disconnectError = lastDisconnect?.error;
      const boom = disconnectError instanceof Boom ? disconnectError : new Boom(disconnectError);
      const statusCode = boom.output?.statusCode;
      const loggedOut = statusCode === DisconnectReason.loggedOut;
      const disconnectMessage = disconnectError instanceof Error ? disconnectError.message : String(disconnectError ?? "");

      this.socket = null;
      await this.patchStatus({
        connectionState: loggedOut ? "logged_out" : "close",
        isConnected: false,
        qr: null,
        qrDataUrl: null,
        qrUpdatedAt: null,
        lastDisconnectedAt: nowIso(),
        lastError: disconnectError ? String(disconnectError) : null
      });

      if (loggedOut) {
        this.options.logger.warn(
          {accountId: this.options.accountId, statusCode, disconnectMessage},
          "WhatsApp session logged out"
        );
        return;
      }

      if (this.manualDisconnect) {
        this.options.logger.info(
          {accountId: this.options.accountId, statusCode, disconnectMessage},
          "WhatsApp socket closed after manual disconnect"
        );
        return;
      }

      this.options.logger.warn(
        {accountId: this.options.accountId, statusCode, disconnectMessage},
        "WhatsApp socket closed unexpectedly"
      );
      this.scheduleReconnect();
    }
  }

  private async handleHistorySyncEvent(event: any): Promise<void> {
    const contacts = Array.isArray(event?.contacts) ? event.contacts : [];
    const messages = Array.isArray(event?.messages) ? event.messages : [];

    if (contacts.length > 0) {
      this.recordContactActivity();
      const result = await this.options.contactStore.upsertRawContacts(contacts, "history_sync");
      await this.patchStatus({contactCount: result.total});
      this.logContactEvent("messaging-history.set", contacts.length, result);
    }

    if (messages.length > 0) {
      await this.handleMessagesEvent("history_sync", "messaging-history.set:messages", messages);
    }
  }

  private async handleContactsEvent(
    source: ContactRecord["source"],
    eventName: string,
    contacts: any[]
  ): Promise<void> {
    const list = Array.isArray(contacts) ? contacts : [];
    if (list.length === 0) {
      return;
    }

    this.recordContactActivity();
    const result = await this.options.contactStore.upsertRawContacts(list, source);
    await this.patchStatus({contactCount: result.total});
    this.logContactEvent(eventName, list.length, result);
  }

  private logContactEvent(eventName: string, inputCount: number, result: {added: number; updated: number; total: number}): void {
    const logPayload = {
      accountId: this.options.accountId,
      eventName,
      inputCount,
      added: result.added,
      updated: result.updated,
      total: result.total
    };
    if (this.options.config.logBaileysEvents) {
      this.options.logger.debug(logPayload, "Processed contact event");
    } else {
      this.options.logger.info(logPayload, "Processed contact event");
    }
  }

  private handleLabelsEditEvent(label: unknown): void {
    const changed = this.options.labelStore.applyLabelEdit(label);
    if (!changed) {
      return;
    }

    this.options.logger.debug(
      {accountId: this.options.accountId, eventName: "labels.edit"},
      "Processed label edit event"
    );
  }

  private handleLabelsAssociationEvent(event: unknown): void {
    const raw = event as {type?: unknown; association?: {type?: unknown}};
    const changed = this.options.labelStore.applyAssociationEvent(event);
    if (!changed) {
      return;
    }

    this.options.logger.debug(
      {accountId: this.options.accountId, eventName: "labels.association", associationType: raw.association?.type, type: raw.type},
      "Processed label association event"
    );
  }

  private async handleMessagesUpsertEvent(event: any): Promise<void> {
    const messages = Array.isArray(event?.messages) ? event.messages : [];
    if (messages.length === 0) {
      return;
    }

    await this.handleMessagesEvent("messages_upsert", `messages.upsert:${String(event?.type || "unknown")}`, messages);
  }

  private async handleMessagesEvent(source: "history_sync" | "messages_upsert", eventName: string, messages: any[]): Promise<void> {
    await this.upsertMessages(source, eventName, messages);
  }

  private async upsertMessages(
    source: ConversationMessageSource,
    eventName: string,
    messages: any[]
  ): Promise<{
    added: number;
    updated: number;
    totalMessages: number;
    latestActivities: unknown[];
    normalizedMessages: ConversationMessageRecord[];
  }> {
    const result = await this.options.messageStore.upsertRawMessages(messages, source, {
      lookupPnForLid: (lid) => this.lookupPnForLid(lid)
    });
    if (result.latestActivities.length > 0) {
      const contactActivityResult = this.options.contactStore.applyMessageActivities(result.latestActivities);
      if (contactActivityResult.updated > 0) {
        await this.patchStatus({contactCount: contactActivityResult.total});
      }
    }

    this.logMessageEvent(eventName, messages.length, result);
    return result;
  }

  private logMessageEvent(
    eventName: string,
    inputCount: number,
    result: {added: number; updated: number; totalMessages: number; latestActivities: unknown[]}
  ): void {
    const payload = {
      accountId: this.options.accountId,
      eventName,
      inputCount,
      added: result.added,
      updated: result.updated,
      totalMessages: result.totalMessages,
      activityPatches: result.latestActivities.length
    };

    if (this.options.config.logBaileysEvents) {
      this.options.logger.debug(payload, "Processed message event");
    } else {
      this.options.logger.info(payload, "Processed message event");
    }
  }

  private recordContactActivity(): void {
    this.contactEventsObserved += 1;
    this.lastContactEventAtMs = Date.now();
  }

  private handleLidMappingUpdateEvent(event: {lid?: string; pn?: string} | null | undefined): void {
    const lid = typeof event?.lid === "string" ? event.lid : "";
    const pn = typeof event?.pn === "string" ? event.pn : "";
    if (!lid || !pn) {
      return;
    }

    this.options.jidMappingStore.rememberPair(lid, pn, "lid_mapping_event");
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.manualDisconnect || this.reconnectTimer) {
      return;
    }

    if (this.reconnectAttempts >= 5) {
      void this.patchStatus({
        connectionState: "error",
        lastError: "Reconnect attempts exhausted"
      });
      this.options.logger.error({accountId: this.options.accountId}, "Reconnect attempts exhausted");
      return;
    }

    const delayMs = Math.min(30_000, 1_000 * (2 ** this.reconnectAttempts));
    this.reconnectAttempts += 1;

    this.options.logger.warn(
      {accountId: this.options.accountId, reconnectAttempt: this.reconnectAttempts, delayMs},
      "Scheduling reconnect"
    );

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect({preserveReconnectAttempts: true}).catch((error) => {
        this.options.logger.error({err: error, accountId: this.options.accountId}, "Reconnect attempt failed");
      });
    }, delayMs);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private resolveMessageTargetJid(jid: string): string {
    const trimmed = typeof jid === "string" ? jid.trim() : "";
    if (!trimmed) {
      throw new AppError(400, "BAD_REQUEST", "Contact JID is required");
    }

    const contact = this.options.contactStore.get(trimmed);
    if (contact) {
      return contact.jid;
    }

    return this.options.jidMappingStore.canonicalizeAnyJid(trimmed);
  }

  private async lookupPnForLid(lid: string): Promise<string | null> {
    const socket = this.socket;
    const map = socket?.signalRepository?.lidMapping;
    if (!map || typeof map.getPNForLID !== "function") {
      return null;
    }

    try {
      const pn = await map.getPNForLID(lid);
      if (typeof pn === "string" && pn.trim()) {
        this.options.jidMappingStore.rememberPair(lid, pn, "signal_repository");
        this.options.logger.debug({accountId: this.options.accountId, lid}, "Resolved PN from Baileys LID cache");
        return pn;
      }

      this.options.logger.debug({accountId: this.options.accountId, lid}, "Baileys LID cache miss");
      return null;
    } catch (error) {
      this.options.logger.debug({err: error, accountId: this.options.accountId, lid}, "Baileys LID cache lookup failed");
      return null;
    }
  }

  private async patchStatus(
    patch: Partial<AccountStatus> & {sync?: SyncRunStatus}
  ): Promise<void> {
    this.status = {
      ...this.status,
      ...patch,
      sync: patch.sync ? {...patch.sync} : this.status.sync,
      updatedAt: nowIso()
    };

    if (typeof patch.contactCount === "undefined") {
      this.status.contactCount = this.options.contactStore.count();
    }

    await this.persistState();
  }

  private isCurrentSyncGeneration(syncGeneration: number): boolean {
    return syncGeneration === this.syncGeneration;
  }

  private async persistState(): Promise<void> {
    this.persistPromise = this.persistPromise
      .catch(() => undefined)
      .then(async () => {
        await this.options.sqliteRepository.writeAccountStatus(this.status);
      });

    await this.persistPromise;
  }

  private async requestAppStateContactResync(): Promise<void> {
    const socket = this.socket as
      | {
          resyncAppState?: (
            collections: readonly (typeof APP_STATE_PATCH_NAMES)[number][],
            isInitialSync: boolean
          ) => Promise<void>;
        }
      | null;

    if (!socket?.resyncAppState) {
      this.options.logger.debug(
        {accountId: this.options.accountId},
        "Socket does not expose resyncAppState; skipping contact app-state resync"
      );
      return;
    }

    this.options.logger.info(
      {accountId: this.options.accountId, collections: APP_STATE_PATCH_NAMES},
      "Requesting app-state resync for contact synchronization"
    );

    try {
      await socket.resyncAppState(APP_STATE_PATCH_NAMES, false);
      this.options.logger.info({accountId: this.options.accountId}, "Completed app-state resync request");
    } catch (error) {
      this.options.logger.warn(
        {err: error, accountId: this.options.accountId},
        "App-state resync request failed during contact sync; continuing with cached contact snapshot"
      );
    }
  }
}

export function socketProfileForAuthState(_authState: {creds?: {registered?: boolean; me?: {id?: string} | null}}): SocketProfile {
  return {
    // Baileys defaults to Chrome for QR connections. The optional Desktop profile can request
    // more history, but current WhatsApp pairing/passkey flows can terminate it with 428.
    browser: Browsers.macOS("Chrome"),
    syncFullHistory: true
  };
}

function collectTagLookupJids(jid: string, mappingStore: JidMappingStore): string[] {
  const set = new Set<string>();
  const normalized = typeof jid === "string" ? jid.trim() : "";
  if (!normalized) {
    return [];
  }

  set.add(normalized);
  set.add(mappingStore.canonicalizeAnyJid(normalized));

  if (isLidJid(normalized)) {
    const pn = mappingStore.getPnForLid(normalized);
    if (pn) {
      set.add(pn);
      for (const lid of mappingStore.getLidsForPn(pn)) {
        set.add(lid);
      }
    }
  }

  if (isPnUserJid(normalized)) {
    for (const lid of mappingStore.getLidsForPn(normalized)) {
      set.add(lid);
    }
  }

  return [...set];
}

function emptySyncStatus(): SyncRunStatus {
  return {
    syncRunId: null,
    status: "idle",
    startedAt: null,
    completedAt: null,
    durationMs: null,
    contactsWritten: 0,
    eventsObserved: 0,
    error: null
  };
}

function normalizeAvatarUrl(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }

  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function isUnavailableProfilePictureError(error: unknown): boolean {
  const boom = error instanceof Boom ? error : null;
  const statusCode = boom?.output?.statusCode;
  if (statusCode === 401 || statusCode === 403 || statusCode === 404) {
    return true;
  }

  const message = error instanceof Error ? error.message : String(error ?? "");
  const normalized = message.toLowerCase();

  return [
    "profile picture",
    "profile photo",
    "picture not found",
    "no profile picture",
    "status code 404",
    "forbidden",
    "not authorized"
  ].some((snippet) => normalized.includes(snippet));
}

function normalizeOutboundText(value: unknown): string {
  if (typeof value !== "string") {
    throw new AppError(400, "BAD_REQUEST", "Field 'text' must be a non-empty string");
  }

  const trimmed = value.trim();
  if (!trimmed) {
    throw new AppError(400, "BAD_REQUEST", "Field 'text' must be a non-empty string");
  }

  return trimmed;
}

function normalizeSentRawMessage(rawMessage: any, chatJid: string, text: string): any {
  const raw = rawMessage && typeof rawMessage === "object" ? rawMessage : {};
  const key = raw.key && typeof raw.key === "object" ? raw.key : {};
  const messageId = typeof key.id === "string" && key.id.trim() ? key.id.trim() : crypto.randomUUID();
  const message = raw.message && typeof raw.message === "object" ? raw.message : {conversation: text};

  return {
    ...raw,
    key: {
      ...key,
      id: messageId,
      remoteJid: chatJid,
      fromMe: true
    },
    messageTimestamp: raw.messageTimestamp ?? Math.floor(Date.now() / 1000),
    message
  };
}

async function getSocketVersion(logger: Logger): Promise<WaVersionInfo> {
  if (!waVersionPromise) {
    waVersionPromise = (async () => {
      try {
        const response = await fetchLatestWaWebVersion();
        if (!response.error) {
          logger.info(
            {waVersion: response.version, versionSource: "wa-web", isLatest: response.isLatest},
            "Resolved WhatsApp Web version for Baileys socket"
          );
          return {version: response.version, source: "wa-web", isLatest: response.isLatest};
        }

        logger.warn({err: response.error}, "Failed to fetch latest WA web version; trying Baileys version fallback");
      } catch (error) {
        logger.warn({err: error}, "Failed to fetch latest WA web version; trying Baileys version fallback");
      }

      try {
        const response = await fetchLatestBaileysVersion();
        if (!response.error) {
          logger.info(
            {waVersion: response.version, versionSource: "baileys", isLatest: response.isLatest},
            "Resolved WhatsApp Web version for Baileys socket"
          );
          return {version: response.version, source: "baileys", isLatest: response.isLatest};
        }

        logger.warn({err: response.error}, "Failed to fetch latest Baileys version; using package default socket version");
      } catch (error) {
        logger.warn({err: error}, "Failed to fetch latest Baileys version; using package default socket version");
      }

      // Package default in baileys Defaults is currently [2, 3000, ...]
      // Keep a conservative fallback so the socket can still start offline.
      return {version: [2, 3000, 1027934701], source: "default"};
    })();
  }

  return waVersionPromise;
}
