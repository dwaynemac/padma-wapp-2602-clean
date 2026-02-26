import type {Logger} from "pino";
import {nowIso} from "../utils/time.js";
import {FileRepository} from "./fileRepository.js";

export type JidMappingSource = "message_key_alt" | "signal_repository" | "lid_mapping_event" | "contact_phone_number";

interface PersistedJidMappingStore {
  items: Array<{lid: string; pn: string}>;
  updatedAt: string;
}

interface JidMappingStoreOptions {
  accountId: string;
  jidMappingsFile: string;
  fileRepository: FileRepository;
  logger: Logger;
  storeWriteMs: number;
}

export class JidMappingStore {
  private readonly lidToPn = new Map<string, string>();
  private readonly pnToLids = new Map<string, Set<string>>();
  private loaded = false;
  private dirty = false;
  private flushTimer: NodeJS.Timeout | null = null;

  constructor(private readonly options: JidMappingStoreOptions) {}

  async load(): Promise<void> {
    if (this.loaded) {
      return;
    }

    const payload = await this.options.fileRepository.readJson<PersistedJidMappingStore>(
      this.options.jidMappingsFile,
      {items: [], updatedAt: nowIso()}
    );

    this.lidToPn.clear();
    this.pnToLids.clear();

    for (const item of payload.items || []) {
      if (!item || typeof item !== "object") {
        continue;
      }

      const lid = normalizeLidJid((item as {lid?: unknown}).lid);
      const pn = normalizePnUserJid((item as {pn?: unknown}).pn);
      if (!lid || !pn) {
        continue;
      }

      this.setMapping(lid, pn);
    }

    this.loaded = true;
    this.options.logger.debug(
      {accountId: this.options.accountId, mappings: this.lidToPn.size},
      "Loaded JID mapping store"
    );
  }

  isDirty(): boolean {
    return this.dirty;
  }

  getPnForLid(lid: string): string | null {
    const normalizedLid = normalizeLidJid(lid);
    if (!normalizedLid) {
      return null;
    }

    return this.lidToPn.get(normalizedLid) || null;
  }

  getLidsForPn(pnJid: string): string[] {
    const normalizedPn = normalizePnUserJid(pnJid);
    if (!normalizedPn) {
      return [];
    }

    return [...(this.pnToLids.get(normalizedPn) || new Set<string>())].sort((a, b) => a.localeCompare(b));
  }

  rememberPair(lid: string, pn: string, source: JidMappingSource): boolean {
    const normalizedLid = normalizeLidJid(lid);
    const normalizedPn = normalizePnUserJid(pn);

    if (!normalizedLid || !normalizedPn) {
      this.options.logger.debug(
        {accountId: this.options.accountId, lid, pn, source},
        "Ignored invalid LID/PN mapping pair"
      );
      return false;
    }

    const previousPn = this.lidToPn.get(normalizedLid) || null;
    if (previousPn === normalizedPn) {
      return false;
    }

    this.setMapping(normalizedLid, normalizedPn);
    this.dirty = true;
    this.scheduleFlush();
    this.options.logger.debug(
      {
        accountId: this.options.accountId,
        lid: normalizedLid,
        pn: normalizedPn,
        source,
        updated: Boolean(previousPn)
      },
      "Learned LID/PN mapping"
    );
    return true;
  }

  canonicalizeUserJid(jid: string): string {
    const trimmed = typeof jid === "string" ? jid.trim() : "";
    if (!trimmed) {
      return jid;
    }

    const mapped = this.getPnForLid(trimmed);
    return mapped || trimmed;
  }

  canonicalizeAnyJid(jid: string): string {
    const trimmed = typeof jid === "string" ? jid.trim() : "";
    if (!trimmed) {
      return jid;
    }

    if (!isLidJid(trimmed)) {
      return trimmed;
    }

    return this.canonicalizeUserJid(trimmed);
  }

  async flush(): Promise<number> {
    if (!this.loaded) {
      await this.load();
    }

    if (!this.dirty) {
      return this.lidToPn.size;
    }

    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }

    const items = [...this.lidToPn.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([lid, pn]) => ({lid, pn}));

    await this.options.fileRepository.writeJsonAtomic(this.options.jidMappingsFile, {
      items,
      updatedAt: nowIso()
    } satisfies PersistedJidMappingStore);

    this.dirty = false;
    this.options.logger.debug(
      {accountId: this.options.accountId, mappings: this.lidToPn.size},
      "Flushed JID mapping store"
    );
    return this.lidToPn.size;
  }

  dispose(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
  }

  private setMapping(lid: string, pn: string): void {
    const previousPn = this.lidToPn.get(lid);
    if (previousPn && previousPn !== pn) {
      const previousSet = this.pnToLids.get(previousPn);
      if (previousSet) {
        previousSet.delete(lid);
        if (previousSet.size === 0) {
          this.pnToLids.delete(previousPn);
        }
      }
    }

    this.lidToPn.set(lid, pn);
    const nextSet = this.pnToLids.get(pn) || new Set<string>();
    nextSet.add(lid);
    this.pnToLids.set(pn, nextSet);
  }

  private scheduleFlush(): void {
    if (this.flushTimer) {
      return;
    }

    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      void this.flush().catch((error) => {
        this.options.logger.error({err: error, accountId: this.options.accountId}, "Failed to flush JID mapping store");
      });
    }, this.options.storeWriteMs);
  }
}

export function isLidJid(value: unknown): value is string {
  return typeof value === "string" && value.trim().endsWith("@lid");
}

export function isPnUserJid(value: unknown): value is string {
  return typeof value === "string" && /^\d+@s\.whatsapp\.net$/.test(value.trim());
}

export function normalizeLidJid(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }

  const trimmed = value.trim();
  return trimmed.endsWith("@lid") ? trimmed : null;
}

export function normalizePnUserJid(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }

  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }

  if (/^\d+@s\.whatsapp\.net$/.test(trimmed)) {
    return trimmed;
  }

  const digits = trimmed.replace(/[^\d]/g, "");
  if (!digits) {
    return null;
  }

  return `${digits}@s.whatsapp.net`;
}

