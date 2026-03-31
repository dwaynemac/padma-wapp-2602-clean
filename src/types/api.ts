import type {
  AccountStatus,
  ContactCheckResult,
  AccountSummary,
  ContactAvatarResult,
  ContactListResult,
  ContactWithTagsResult,
  ConversationMessageRecord,
  ConversationResult,
  SyncRunStatus
} from "./domain.js";

export type ApiErrorCode =
  | "UNAUTHORIZED"
  | "INVALID_ACCOUNT_ID"
  | "ACCOUNT_NOT_FOUND"
  | "NOT_CONNECTED"
  | "SYNC_IN_PROGRESS"
  | "BAD_REQUEST"
  | "INTERNAL_ERROR";

export interface ApiErrorPayload {
  code: ApiErrorCode;
  message: string;
  details?: unknown;
}

export interface ApiErrorResponse {
  error: ApiErrorPayload;
}

export interface HealthResponse {
  ok: true;
  service: string;
  time: string;
  uptimeSec: number;
}

export interface AccountsListResponse {
  items: AccountSummary[];
}

export interface AccountResponse {
  account: AccountStatus;
}

export interface SyncResponse {
  sync: SyncRunStatus;
  account: AccountStatus;
}

export interface ContactListResponse extends ContactListResult {}

export interface ContactResponse extends ContactWithTagsResult {}

export interface ContactCheckResponse extends ContactCheckResult {}

export interface ContactAvatarResponse extends ContactAvatarResult {}

export interface ConversationResponse extends ConversationResult {}

export interface SendTextMessageRequest {
  text: string;
}

export interface SendMessageResponse {
  message: ConversationMessageRecord;
}
