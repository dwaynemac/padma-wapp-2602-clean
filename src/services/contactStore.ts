import type {Logger} from "pino";
import type {ContactListQuery, ContactListResult, ContactRecord} from "../types/domain.js";
import {decodeOffsetCursor, encodeOffsetCursor} from "../utils/pagination.js";
import {nowIso} from "../utils/time.js";
import {FileRepository} from "./fileRepository.js";
import {JidMappingStore, isLidJid, isPnUserJid, normalizePnUserJid} from "./jidMappingStore.js";

interface PersistedContactStore {
  items: ContactRecord[];
  updatedAt: string;
}

export interface ContactUpsertResult {
  added: number;
  updated: number;
  total: number;
}

export interface ContactActivityPatch {
  jid: string;
  lastActivityAt: string;
  lastMessagePreview: string | null;
  lastMessageType: string | null;
  lastMessageFromMe: boolean | null;
  bestEffortDisplayName?: string | null;
}

interface ContactStoreOptions {
  accountId: string;
  contactsFile: string;
  fileRepository: FileRepository;
  jidMappingStore?: JidMappingStore;
  logger: Logger;
  storeWriteMs: number;
}

export class ContactStore {
  private readonly contacts = new Map<string, ContactRecord>();
  private loaded = false;
  private dirty = false;
  private flushTimer: NodeJS.Timeout | null = null;

  constructor(private readonly options: ContactStoreOptions) {}

  async load(): Promise<void> {
    if (this.loaded) {
      return;
    }

    const payload = await this.options.fileRepository.readJson<PersistedContactStore>(
      this.options.contactsFile,
      {items: [], updatedAt: nowIso()}
    );

    for (const item of payload.items) {
      this.contacts.set(item.jid, {
        ...item,
        lastActivityAt: item.lastActivityAt ?? null,
        lastMessagePreview: item.lastMessagePreview ?? null,
        lastMessageType: item.lastMessageType ?? null,
        lastMessageFromMe: item.lastMessageFromMe ?? null
      });
    }

    this.loaded = true;
    this.options.logger.debug(
      {accountId: this.options.accountId, count: this.contacts.size},
      "Loaded contact store"
    );
  }

  count(): number {
    return this.contacts.size;
  }

  isDirty(): boolean {
    return this.dirty;
  }

  get(jid: string): ContactRecord | null {
    const record = this.findByAliasJid(jid);
    return record ? cloneContact(record) : null;
  }

  applyMessageActivities(activities: ContactActivityPatch[]): {updated: number; total: number} {
    let updated = 0;

    for (const activity of activities) {
      const canonicalJid = this.options.jidMappingStore?.canonicalizeAnyJid(activity.jid) || activity.jid;
      const existing = this.findByAliasJid(canonicalJid) ?? this.findByAliasJid(activity.jid) ?? this.findByPhoneNumberJid(canonicalJid);
      if (!existing) {
        continue;
      }

      const currentTs = existing.lastActivityAt ? Date.parse(existing.lastActivityAt) : Number.NaN;
      const incomingTs = Date.parse(activity.lastActivityAt);
      if (Number.isNaN(incomingTs)) {
        continue;
      }

      if (!Number.isNaN(currentTs) && incomingTs < currentTs) {
        continue;
      }

      const next: ContactRecord = {
        ...existing,
        lastActivityAt: activity.lastActivityAt,
        lastMessagePreview: activity.lastMessagePreview,
        lastMessageType: activity.lastMessageType,
        lastMessageFromMe: activity.lastMessageFromMe
      };

      if (
        activity.bestEffortDisplayName
        && !existing.isGroup
        && !existing.displayName
        && !existing.notify
        && !existing.verifiedName
      ) {
        next.displayName = activity.bestEffortDisplayName;
        next.updatedAt = nowIso();
      }

      this.contacts.set(existing.jid, next);
      updated += 1;
    }

    if (updated > 0) {
      this.dirty = true;
      this.scheduleFlush();
    }

    return {updated, total: this.contacts.size};
  }

  list(query: ContactListQuery): ContactListResult {
    const offset = decodeOffsetCursor(query.cursor);
    const q = query.q?.trim().toLowerCase();
    const updatedSinceMs = query.updatedSince ? Date.parse(query.updatedSince) : Number.NaN;

    let items = [...this.contacts.values()];

    if (q) {
      items = items.filter((item) =>
        [item.jid, item.phoneNumber, item.displayName, item.notify, item.verifiedName]
          .filter(Boolean)
          .some((value) => String(value).toLowerCase().includes(q))
      );
    }

    if (!Number.isNaN(updatedSinceMs)) {
      items = items.filter((item) => Date.parse(item.updatedAt) >= updatedSinceMs);
    }

    items.sort((a, b) => {
      const aActivity = a.lastActivityAt ? Date.parse(a.lastActivityAt) : Number.NaN;
      const bActivity = b.lastActivityAt ? Date.parse(b.lastActivityAt) : Number.NaN;
      const aHasActivity = !Number.isNaN(aActivity);
      const bHasActivity = !Number.isNaN(bActivity);
      if (aHasActivity || bHasActivity) {
        if (aHasActivity && !bHasActivity) return -1;
        if (!aHasActivity && bHasActivity) return 1;
        if (aHasActivity && bHasActivity && aActivity !== bActivity) {
          return bActivity - aActivity;
        }
      }

      const aName = a.displayName || a.notify || a.verifiedName || a.jid;
      const bName = b.displayName || b.notify || b.verifiedName || b.jid;
      return aName.localeCompare(bName) || a.jid.localeCompare(b.jid);
    });

    const total = items.length;
    const pageItems = items.slice(offset, offset + query.limit).map(cloneContact);
    const nextOffset = offset + query.limit;

    return {
      items: pageItems,
      page: {
        nextCursor: nextOffset < total ? encodeOffsetCursor(nextOffset) : null,
        limit: query.limit,
        total
      }
    };
  }

  async upsertRawContacts(
    rawContacts: unknown[],
    source: ContactRecord["source"]
  ): Promise<ContactUpsertResult> {
    let added = 0;
    let updated = 0;

    for (const rawContact of rawContacts) {
      const rawId = contactId(rawContact);
      if (!rawId) {
        continue;
      }

      if (isLidJid(rawId)) {
        const rawPhoneNumber = extractRawPhoneNumber(rawContact);
        if (rawPhoneNumber) {
          this.options.jidMappingStore?.rememberPair(rawId, rawPhoneNumber, "contact_phone_number");
        }
      }

      const existingRecords = this.findExistingContactsForRaw(rawContact, rawId);
      const existingForNormalize = this.pickExistingForNormalize(existingRecords, rawId);
      const normalized = normalizeContact(
        this.options.accountId,
        rawContact,
        source,
        existingForNormalize || undefined,
        this.options.jidMappingStore
      );
      if (!normalized) {
        continue;
      }

      if (existingRecords.length > 0) {
        updated += 1;
      } else {
        added += 1;
      }

      let mergedExisting = existingRecords.find((record) => record.jid === normalized.jid) || null;
      for (const record of existingRecords) {
        if (record.jid === normalized.jid) {
          continue;
        }

        mergedExisting = mergedExisting ? mergeContacts(mergedExisting, record) : record;
      }

      for (const record of existingRecords) {
        if (record.jid !== normalized.jid) {
          this.contacts.delete(record.jid);
        }
      }

      this.contacts.set(normalized.jid, mergedExisting ? mergeContacts(mergedExisting, normalized) : normalized);
    }

    if (added > 0 || updated > 0) {
      this.dirty = true;
      this.scheduleFlush();
    }

    return {added, updated, total: this.contacts.size};
  }

  async flush(): Promise<number> {
    if (!this.loaded) {
      await this.load();
    }

    if (!this.dirty) {
      return this.contacts.size;
    }

    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }

    const payload: PersistedContactStore = {
      items: [...this.contacts.values()],
      updatedAt: nowIso()
    };

    await this.options.fileRepository.writeJsonAtomic(this.options.contactsFile, payload);
    this.dirty = false;
    this.options.logger.debug(
      {accountId: this.options.accountId, count: this.contacts.size},
      "Flushed contact store"
    );
    return this.contacts.size;
  }

  dispose(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
  }

  private findByPhoneNumberJid(jid: string): ContactRecord | null {
    const prefix = jid.includes("@") ? jid.split("@")[0] : jid;
    if (!/^\d+$/.test(prefix)) {
      return null;
    }

    for (const contact of this.contacts.values()) {
      if (contact.phoneNumber === prefix) {
        return contact;
      }
    }

    return null;
  }

  private findByAliasJid(jid: string): ContactRecord | null {
    const trimmed = typeof jid === "string" ? jid.trim() : "";
    if (!trimmed) {
      return null;
    }

    const mappingStore = this.options.jidMappingStore;
    if (mappingStore && isLidJid(trimmed)) {
      const mappedPn = mappingStore.getPnForLid(trimmed);
      if (mappedPn) {
        const canonical = this.contacts.get(mappedPn);
        if (canonical) {
          return canonical;
        }
      }
    }

    const direct = this.contacts.get(trimmed);
    if (direct) {
      return direct;
    }

    if (mappingStore && isPnUserJid(trimmed)) {
      for (const lid of mappingStore.getLidsForPn(trimmed)) {
        const alias = this.contacts.get(lid);
        if (alias) {
          return alias;
        }
      }
    }

    return null;
  }

  private findExistingContactsForRaw(rawContact: unknown, rawId: string): ContactRecord[] {
    const keys = new Set<string>([rawId]);
    const mappingStore = this.options.jidMappingStore;

    if (mappingStore) {
      if (isLidJid(rawId)) {
        const mappedPn = mappingStore.getPnForLid(rawId);
        if (mappedPn) {
          keys.add(mappedPn);
        }
      }

      const rawPhoneNumber = extractRawPhoneNumber(rawContact);
      const pnFromPhone = rawPhoneNumber ? normalizePnUserJid(rawPhoneNumber) : null;
      if (pnFromPhone) {
        keys.add(pnFromPhone);
      }

      for (const key of [...keys]) {
        if (!isPnUserJid(key)) {
          continue;
        }
        for (const lid of mappingStore.getLidsForPn(key)) {
          keys.add(lid);
        }
      }
    }

    const records: ContactRecord[] = [];
    for (const key of keys) {
      const record = this.contacts.get(key);
      if (record && !records.some((item) => item.jid === record.jid)) {
        records.push(record);
      }
    }

    return records;
  }

  private pickExistingForNormalize(existingRecords: ContactRecord[], rawId: string): ContactRecord | null {
    if (existingRecords.length === 0) {
      return null;
    }

    const mappingStore = this.options.jidMappingStore;
    if (mappingStore && isLidJid(rawId)) {
      const mappedPn = mappingStore.getPnForLid(rawId);
      if (mappedPn) {
        const canonical = existingRecords.find((record) => record.jid === mappedPn);
        if (canonical) {
          return canonical;
        }
      }
    }

    return existingRecords.find((record) => record.jid === rawId) || existingRecords[0];
  }

  private scheduleFlush(): void {
    if (this.flushTimer) {
      return;
    }

    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      void this.flush().catch((error) => {
        this.options.logger.error({err: error, accountId: this.options.accountId}, "Failed to flush contacts");
      });
    }, this.options.storeWriteMs);
  }
}

function cloneContact(contact: ContactRecord): ContactRecord {
  return {...contact};
}

function contactId(rawContact: unknown): string | null {
  if (!rawContact || typeof rawContact !== "object") {
    return null;
  }

  const raw = rawContact as Record<string, unknown>;
  const jid = raw.id ?? raw.jid;
  return typeof jid === "string" && jid.trim() ? jid.trim() : null;
}

export function normalizeContact(
  accountId: string,
  rawContact: unknown,
  source: ContactRecord["source"],
  existing?: ContactRecord,
  jidMappingStore?: JidMappingStore
): ContactRecord | null {
  const rawJid = contactId(rawContact);
  if (!rawJid) {
    return null;
  }

  const raw = (rawContact ?? {}) as Record<string, unknown>;
  const rawNotify = typeof raw.notify === "string" ? raw.notify : null;
  const rawName = typeof raw.name === "string" ? raw.name : null;
  const rawVerified =
    typeof raw.verifiedName === "string"
      ? raw.verifiedName
      : typeof raw.verifiedBizName === "string"
        ? raw.verifiedBizName
        : null;
  const rawPhoneNumber = normalizeString(raw.phoneNumber);
  const mappedContactJid = canonicalizeContactJid(rawJid, rawPhoneNumber, jidMappingStore);
  const jid = mappedContactJid || rawJid;
  const jidPrefix = jid.includes("@") ? jid.split("@")[0] : jid;

  return {
    accountId,
    jid,
    phoneNumber: rawPhoneNumber ?? (jidPrefix && /^\d+$/.test(jidPrefix) ? jidPrefix : existing?.phoneNumber ?? null),
    displayName: rawName ?? rawNotify ?? rawVerified ?? existing?.displayName ?? null,
    notify: rawNotify ?? existing?.notify ?? null,
    verifiedName: rawVerified ?? existing?.verifiedName ?? null,
    isBusiness: Boolean(rawVerified ?? existing?.verifiedName),
    isGroup: jid.endsWith("@g.us"),
    isMe: typeof raw.isMe === "boolean" ? raw.isMe : existing?.isMe ?? false,
    lastActivityAt: existing?.lastActivityAt ?? null,
    lastMessagePreview: existing?.lastMessagePreview ?? null,
    lastMessageType: existing?.lastMessageType ?? null,
    lastMessageFromMe: existing?.lastMessageFromMe ?? null,
    updatedAt: nowIso(),
    source
  };
}

function normalizeString(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }

  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function extractRawPhoneNumber(rawContact: unknown): string | null {
  if (!rawContact || typeof rawContact !== "object") {
    return null;
  }

  return normalizeString((rawContact as Record<string, unknown>).phoneNumber);
}

function canonicalizeContactJid(jid: string, rawPhoneNumber: string | null, jidMappingStore?: JidMappingStore): string | null {
  if (!jidMappingStore) {
    return null;
  }

  if (!isLidJid(jid)) {
    return null;
  }

  const pnFromContact = rawPhoneNumber ? normalizePnUserJid(rawPhoneNumber) : null;
  if (pnFromContact) {
    return pnFromContact;
  }

  return jidMappingStore.getPnForLid(jid);
}

function mergeContacts(existing: ContactRecord, incoming: ContactRecord): ContactRecord {
  return {
    ...existing,
    ...incoming,
    phoneNumber: incoming.phoneNumber ?? existing.phoneNumber,
    displayName: incoming.displayName ?? existing.displayName,
    notify: incoming.notify ?? existing.notify,
    verifiedName: incoming.verifiedName ?? existing.verifiedName,
    isBusiness: incoming.isBusiness || existing.isBusiness,
    isMe: incoming.isMe || existing.isMe,
    lastActivityAt: existing.lastActivityAt,
    lastMessagePreview: existing.lastMessagePreview,
    lastMessageType: existing.lastMessageType,
    lastMessageFromMe: existing.lastMessageFromMe,
    source: incoming.source,
    updatedAt: incoming.updatedAt
  };
}
