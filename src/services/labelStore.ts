import type {Logger} from "pino";
import type {ContactTag} from "../types/domain.js";
import {nowIso} from "../utils/time.js";
import {FileRepository} from "./fileRepository.js";

interface StoredLabel {
  id: string;
  name: string;
  color: number | null;
  deleted: boolean;
  predefinedId: string | null;
}

interface PersistedLabelStore {
  labels: StoredLabel[];
  chatAssociations: Array<{chatId: string; labelIds: string[]}>;
  updatedAt: string;
}

interface LabelStoreOptions {
  accountId: string;
  labelsFile: string;
  fileRepository: FileRepository;
  logger: Logger;
  storeWriteMs: number;
}

const LABEL_COLOR_HEX: readonly string[] = [
  "#E6007A",
  "#FF7A00",
  "#1DA1F2",
  "#25D366",
  "#FF1744",
  "#D500F9",
  "#00ACC1",
  "#7CB342",
  "#FFD600",
  "#8D6E63",
  "#5E35B1",
  "#F4511E",
  "#43A047",
  "#3949AB",
  "#00C853",
  "#C0CA33",
  "#FFAB00",
  "#6D4C41",
  "#8E24AA",
  "#546E7A"
];

export class LabelStore {
  private readonly labels = new Map<string, StoredLabel>();
  private readonly chatAssociations = new Map<string, Set<string>>();
  private loaded = false;
  private dirty = false;
  private flushTimer: NodeJS.Timeout | null = null;

  constructor(private readonly options: LabelStoreOptions) {}

  async load(): Promise<void> {
    if (this.loaded) {
      return;
    }

    const payload = await this.options.fileRepository.readJson<PersistedLabelStore>(
      this.options.labelsFile,
      {labels: [], chatAssociations: [], updatedAt: nowIso()}
    );

    this.labels.clear();
    this.chatAssociations.clear();

    for (const rawLabel of payload.labels || []) {
      const normalized = normalizeStoredLabel(rawLabel);
      if (!normalized) {
        continue;
      }

      this.labels.set(normalized.id, normalized);
    }

    for (const rawAssociation of payload.chatAssociations || []) {
      if (!rawAssociation || typeof rawAssociation !== "object") {
        continue;
      }

      const chatId = normalizeString((rawAssociation as {chatId?: unknown}).chatId);
      const rawLabelIds = (rawAssociation as {labelIds?: unknown}).labelIds;
      if (!chatId || !Array.isArray(rawLabelIds)) {
        continue;
      }

      const set = new Set<string>();
      for (const rawLabelId of rawLabelIds) {
        const labelId = normalizeString(rawLabelId);
        if (labelId) {
          set.add(labelId);
        }
      }

      if (set.size > 0) {
        this.chatAssociations.set(chatId, set);
      }
    }

    this.loaded = true;
    this.options.logger.debug(
      {
        accountId: this.options.accountId,
        labels: this.labels.size,
        chats: this.chatAssociations.size
      },
      "Loaded label store"
    );
  }

  applyLabelEdit(rawLabel: unknown): boolean {
    const normalized = normalizeIncomingLabel(rawLabel, this.labels);
    if (!normalized) {
      return false;
    }

    const previous = this.labels.get(normalized.id);
    if (previous && labelsEqual(previous, normalized)) {
      return false;
    }

    this.labels.set(normalized.id, normalized);
    this.markDirty();
    return true;
  }

  applyChatAssociationAdd(chatId: unknown, labelId: unknown): boolean {
    const normalizedChatId = normalizeString(chatId);
    const normalizedLabelId = normalizeString(labelId);
    if (!normalizedChatId || !normalizedLabelId) {
      return false;
    }

    const set = this.chatAssociations.get(normalizedChatId) || new Set<string>();
    const hadAssociation = set.has(normalizedLabelId);
    if (hadAssociation) {
      return false;
    }

    set.add(normalizedLabelId);
    this.chatAssociations.set(normalizedChatId, set);
    this.markDirty();
    return true;
  }

  applyChatAssociationRemove(chatId: unknown, labelId: unknown): boolean {
    const normalizedChatId = normalizeString(chatId);
    const normalizedLabelId = normalizeString(labelId);
    if (!normalizedChatId || !normalizedLabelId) {
      return false;
    }

    const set = this.chatAssociations.get(normalizedChatId);
    if (!set || !set.has(normalizedLabelId)) {
      return false;
    }

    set.delete(normalizedLabelId);
    if (set.size === 0) {
      this.chatAssociations.delete(normalizedChatId);
    } else {
      this.chatAssociations.set(normalizedChatId, set);
    }

    this.markDirty();
    return true;
  }

  applyAssociationEvent(event: unknown): boolean {
    if (!event || typeof event !== "object") {
      return false;
    }

    const raw = event as {
      type?: unknown;
      association?: {
        type?: unknown;
        chatId?: unknown;
        labelId?: unknown;
      };
    };

    if (raw.association?.type !== "label_jid") {
      return false;
    }

    if (raw.type === "add") {
      return this.applyChatAssociationAdd(raw.association.chatId, raw.association.labelId);
    }

    if (raw.type === "remove") {
      return this.applyChatAssociationRemove(raw.association.chatId, raw.association.labelId);
    }

    return false;
  }

  listTagsForChatJids(chatJids: string[]): ContactTag[] {
    const uniqueLabelIds = new Set<string>();

    for (const rawChatId of chatJids) {
      const chatId = normalizeString(rawChatId);
      if (!chatId) {
        continue;
      }

      const labelIds = this.chatAssociations.get(chatId);
      if (!labelIds) {
        continue;
      }

      for (const labelId of labelIds) {
        uniqueLabelIds.add(labelId);
      }
    }

    const tags: ContactTag[] = [];
    for (const labelId of [...uniqueLabelIds].sort((a, b) => a.localeCompare(b))) {
      const label = this.labels.get(labelId);
      if (!label || label.deleted) {
        continue;
      }

      tags.push({
        id: label.id,
        name: label.name || label.id,
        colorHex: labelColorIdToHex(label.color),
        ...(label.predefinedId ? {predefinedId: label.predefinedId} : {})
      });
    }

    tags.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    return tags;
  }

  async flush(): Promise<{labels: number; chats: number}> {
    if (!this.loaded) {
      await this.load();
    }

    if (!this.dirty) {
      return {
        labels: this.labels.size,
        chats: this.chatAssociations.size
      };
    }

    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }

    const labels = [...this.labels.values()].sort((a, b) => a.id.localeCompare(b.id));
    const chatAssociations = [...this.chatAssociations.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([chatId, labelIds]) => ({chatId, labelIds: [...labelIds].sort((a, b) => a.localeCompare(b))}));

    await this.options.fileRepository.writeJsonAtomic(this.options.labelsFile, {
      labels,
      chatAssociations,
      updatedAt: nowIso()
    } satisfies PersistedLabelStore);

    this.dirty = false;
    this.options.logger.debug(
      {
        accountId: this.options.accountId,
        labels: this.labels.size,
        chats: this.chatAssociations.size
      },
      "Flushed label store"
    );

    return {
      labels: this.labels.size,
      chats: this.chatAssociations.size
    };
  }

  dispose(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
  }

  private markDirty(): void {
    this.dirty = true;
    if (this.flushTimer) {
      return;
    }

    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      void this.flush().catch((error) => {
        this.options.logger.error({err: error, accountId: this.options.accountId}, "Failed to flush label store");
      });
    }, this.options.storeWriteMs);
  }
}

export function labelColorIdToHex(colorId: number | null | undefined): string | null {
  if (typeof colorId !== "number" || !Number.isInteger(colorId)) {
    return null;
  }

  const value = LABEL_COLOR_HEX[colorId];
  return typeof value === "string" ? value : null;
}

function normalizeIncomingLabel(rawLabel: unknown, existing: Map<string, StoredLabel>): StoredLabel | null {
  if (!rawLabel || typeof rawLabel !== "object") {
    return null;
  }

  const raw = rawLabel as Record<string, unknown>;
  const id = normalizeString(raw.id);
  if (!id) {
    return null;
  }

  const previous = existing.get(id);
  const name = normalizeString(raw.name) || previous?.name || "";
  const deleted = typeof raw.deleted === "boolean" ? raw.deleted : previous?.deleted || false;
  const color = normalizeColor(raw.color, previous?.color ?? null);
  const predefinedId = normalizePredefinedId(raw.predefinedId, previous?.predefinedId ?? null);

  return {
    id,
    name,
    color,
    deleted,
    predefinedId
  };
}

function normalizeStoredLabel(rawLabel: unknown): StoredLabel | null {
  if (!rawLabel || typeof rawLabel !== "object") {
    return null;
  }

  const raw = rawLabel as Record<string, unknown>;
  const id = normalizeString(raw.id);
  if (!id) {
    return null;
  }

  return {
    id,
    name: normalizeString(raw.name) || "",
    color: normalizeColor(raw.color, null),
    deleted: typeof raw.deleted === "boolean" ? raw.deleted : false,
    predefinedId: normalizePredefinedId(raw.predefinedId, null)
  };
}

function normalizeColor(value: unknown, fallback: number | null): number | null {
  if (typeof value === "number" && Number.isInteger(value)) {
    return value;
  }

  return fallback;
}

function normalizePredefinedId(value: unknown, fallback: string | null): string | null {
  if (typeof value === "number" && Number.isInteger(value)) {
    return String(value);
  }

  const normalized = normalizeString(value);
  return normalized || fallback;
}

function normalizeString(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }

  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function labelsEqual(a: StoredLabel, b: StoredLabel): boolean {
  return a.id === b.id
    && a.name === b.name
    && a.color === b.color
    && a.deleted === b.deleted
    && a.predefinedId === b.predefinedId;
}
