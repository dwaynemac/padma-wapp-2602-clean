export type ConnectionState = "idle" | "connecting" | "qr" | "open" | "close" | "logged_out" | "error";
export type SyncState = "idle" | "running" | "completed" | "failed";

export interface LoggerContext {
  accountId?: string;
  syncRunId?: string;
  eventName?: string;
}

export interface ContactRecord {
  accountId: string;
  jid: string;
  phoneNumber: string | null;
  displayName: string | null;
  notify: string | null;
  verifiedName: string | null;
  isBusiness: boolean;
  isGroup: boolean;
  isMe: boolean;
  lastActivityAt: string | null;
  lastMessagePreview: string | null;
  lastMessageType: string | null;
  lastMessageFromMe: boolean | null;
  updatedAt: string;
  source: "history_sync" | "contacts_upsert" | "contacts_update";
}

export interface ContactTag {
  id: string;
  name: string;
  colorHex: string | null;
  predefinedId?: string;
}

export interface ContactWithTagsResult {
  item: ContactRecord;
  tags: ContactTag[];
}

export interface ContactCheckResult {
  exists: boolean;
  jid: string | null;
}

export interface SyncRunStatus {
  syncRunId: string | null;
  status: SyncState;
  startedAt: string | null;
  completedAt: string | null;
  durationMs: number | null;
  contactsWritten: number;
  eventsObserved: number;
  error: string | null;
}

export interface AccountStatus {
  accountId: string;
  createdAt: string;
  connectionState: ConnectionState;
  isConnected: boolean;
  qr: string | null;
  qrDataUrl: string | null;
  qrUpdatedAt: string | null;
  lastConnectedAt: string | null;
  lastDisconnectedAt: string | null;
  lastError: string | null;
  contactCount: number;
  sync: SyncRunStatus;
  updatedAt: string;
}

export interface AccountSummary {
  accountId: string;
  createdAt: string;
  connectionState: ConnectionState;
  contactCount: number;
  lastSyncCompletedAt: string | null;
}

export interface ContactListQuery {
  q?: string;
  limit: number;
  cursor?: string;
  updatedSince?: string;
}

export interface ContactListResult {
  items: ContactRecord[];
  page: {
    nextCursor: string | null;
    limit: number;
    total: number;
  };
}

export type ContactAvatarQuality = "low" | "high";

export interface ContactAvatarResult {
  jid: string;
  quality: ContactAvatarQuality;
  avatarUrl: string | null;
  fetchedAt: string;
}

export interface ConversationListQuery {
  limit: number;
}

export type ConversationMessageSource = "history_sync" | "messages_upsert" | "api_send";

export interface ConversationMessageRecord {
  accountId: string;
  chatJid: string;
  messageId: string;
  senderJid: string | null;
  fromMe: boolean;
  timestamp: string;
  text: string | null;
  messageType: string;
  source: ConversationMessageSource;
}

export interface ConversationResult {
  chatJid: string;
  items: ConversationMessageRecord[];
  page: {
    limit: number;
    total: number;
    hasMore: boolean;
  };
}

export interface SendTextMessageInput {
  text: string;
}
