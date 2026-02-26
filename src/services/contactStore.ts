import type {Logger} from "pino";
import type {ContactListQuery, ContactListResult, ContactRecord} from "../types/domain.js";
import {decodeOffsetCursor, encodeOffsetCursor} from "../utils/pagination.js";
import {nowIso} from "../utils/time.js";
import {FileRepository} from "./fileRepository.js";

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
    const record = this.contacts.get(jid);
    return record ? cloneContact(record) : null;
  }

  applyMessageActivities(activities: ContactActivityPatch[]): {updated: number; total: number} {
    let updated = 0;

    for (const activity of activities) {
      const direct = this.contacts.get(activity.jid);
      const existing = direct ?? this.findByPhoneNumberJid(activity.jid);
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
      const normalized = normalizeContact(this.options.accountId, rawContact, source, this.contacts.get(contactId(rawContact) || ""));
      if (!normalized) {
        continue;
      }

      const existing = this.contacts.get(normalized.jid);
      if (existing) {
        updated += 1;
      } else {
        added += 1;
      }

      this.contacts.set(normalized.jid, existing ? mergeContacts(existing, normalized) : normalized);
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
  existing?: ContactRecord
): ContactRecord | null {
  const jid = contactId(rawContact);
  if (!jid) {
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
  const jidPrefix = jid.includes("@") ? jid.split("@")[0] : jid;

  return {
    accountId,
    jid,
    phoneNumber: normalizeString(raw.phoneNumber) ?? (jidPrefix && /^\d+$/.test(jidPrefix) ? jidPrefix : existing?.phoneNumber ?? null),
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
