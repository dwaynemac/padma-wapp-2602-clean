import type {Logger} from "pino";
import type {AppConfig} from "../config.js";
import {AppError} from "../errors.js";
import type {
  AccountStatus,
  AccountSummary,
  ContactCheckResult,
  ContactAvatarQuality,
  ContactAvatarResult,
  ContactListQuery,
  ContactListResult,
  ContactRecord,
  ContactWithTagsResult,
  ConversationMessageRecord,
  ConversationListQuery,
  ConversationResult,
  SendTextMessageInput
} from "../types/domain.js";
import {assertValidAccountId} from "../utils/accountId.js";
import {ContactStore} from "./contactStore.js";
import {JidMappingStore} from "./jidMappingStore.js";
import {LabelStore} from "./labelStore.js";
import {MessageStore} from "./messageStore.js";
import {BaileysSession, type SyncTriggerResult} from "./baileysSession.js";
import {AuthFileRepository} from "./authFileRepository.js";
import {SqliteRepository} from "./sqliteRepository.js";

export interface AccountManagerPort {
  initialize(): Promise<void>;
  listAccounts(): Promise<AccountSummary[]>;
  ensureAccount(accountId: string): Promise<AccountStatus>;
  getStatus(accountId: string): Promise<AccountStatus>;
  connect(accountId: string): Promise<AccountStatus>;
  disconnect(accountId: string): Promise<AccountStatus>;
  logout(accountId: string): Promise<AccountStatus>;
  clearData(accountId: string): Promise<AccountStatus>;
  syncContacts(accountId: string): Promise<SyncTriggerResult>;
  listContacts(accountId: string, query: ContactListQuery): Promise<ContactListResult>;
  getContact(accountId: string, jid: string): Promise<ContactRecord>;
  getContactWithTags(accountId: string, jid: string): Promise<ContactWithTagsResult>;
  checkContactOnWhatsApp(accountId: string, jid: string): Promise<ContactCheckResult>;
  getContactAvatar(accountId: string, jid: string, quality: ContactAvatarQuality): Promise<ContactAvatarResult>;
  getConversation(accountId: string, jid: string, query: ConversationListQuery): Promise<ConversationResult>;
  sendTextMessage(accountId: string, jid: string, input: SendTextMessageInput): Promise<ConversationMessageRecord>;
  shutdown(): Promise<void>;
}

export class AccountManager implements AccountManagerPort {
  private readonly sessions = new Map<string, BaileysSession>();
  private readonly lockedAccounts = new Set<string>();
  private readonly waiters = new Map<string, Array<() => void>>();

  constructor(
    private readonly config: AppConfig,
    private readonly logger: Logger,
    private readonly authFileRepository: AuthFileRepository,
    private readonly sqliteRepository: SqliteRepository
  ) {}

  async initialize(): Promise<void> {
    await this.authFileRepository.ensureDirectory(this.config.dataDir);
    await this.authFileRepository.ensureAccountsDirectory(this.config.dataDir);
    await this.sqliteRepository.initialize();
  }

  async listAccounts(): Promise<AccountSummary[]> {
    await this.initialize();
    const ids = new Set<string>(await this.sqliteRepository.listAccountIds());
    for (const id of await this.authFileRepository.listAccountIds(this.config.dataDir)) {
      ids.add(id);
    }
    for (const id of this.sessions.keys()) {
      ids.add(id);
    }

    const summaries = await Promise.all([...ids].sort().map((id) => this.summaryForAccount(id)));
    return summaries;
  }

  async ensureAccount(accountId: string): Promise<AccountStatus> {
    return this.withAccountLock(accountId, async () => {
      const session = await this.getOrCreateSession(accountId);
      return session.getStatus();
    });
  }

  async getStatus(accountId: string): Promise<AccountStatus> {
    const session = await this.getOrCreateSession(assertValidAccountId(accountId), false);
    return session.getStatus();
  }

  async connect(accountId: string): Promise<AccountStatus> {
    return this.withAccountLock(accountId, async () => {
      const session = await this.getOrCreateSession(accountId);
      return session.connect();
    });
  }

  async disconnect(accountId: string): Promise<AccountStatus> {
    return this.withAccountLock(accountId, async () => {
      const session = await this.getOrCreateSession(accountId, false);
      return session.disconnect();
    });
  }

  async logout(accountId: string): Promise<AccountStatus> {
    return this.withAccountLock(accountId, async () => {
      const session = await this.getOrCreateSession(accountId, false);
      return session.logout();
    });
  }

  async clearData(accountId: string): Promise<AccountStatus> {
    return this.withAccountLock(accountId, async () => {
      const session = await this.getOrCreateSession(accountId, false);
      return session.clearData();
    });
  }

  async syncContacts(accountId: string): Promise<SyncTriggerResult> {
    return this.withAccountLock(accountId, async () => {
      const session = await this.getOrCreateSession(accountId, false);
      return session.syncContacts();
    });
  }

  async listContacts(accountId: string, query: ContactListQuery): Promise<ContactListResult> {
    const session = await this.getOrCreateSession(accountId, false);
    return session.listContacts(query);
  }

  async getContact(accountId: string, jid: string): Promise<ContactRecord> {
    const session = await this.getOrCreateSession(accountId, false);
    const contact = session.getContact(jid);
    if (!contact) {
      throw new AppError(404, "BAD_REQUEST", "Contact not found");
    }

    return contact;
  }

  async getContactWithTags(accountId: string, jid: string): Promise<ContactWithTagsResult> {
    const session = await this.getOrCreateSession(accountId, false);
    const result = session.getContactWithTags(jid);
    if (!result) {
      throw new AppError(404, "BAD_REQUEST", "Contact not found");
    }

    return result;
  }

  async checkContactOnWhatsApp(accountId: string, jid: string): Promise<ContactCheckResult> {
    const session = await this.getOrCreateSession(accountId, false);
    return session.checkContactOnWhatsApp(jid);
  }

  async getContactAvatar(accountId: string, jid: string, quality: ContactAvatarQuality): Promise<ContactAvatarResult> {
    const session = await this.getOrCreateSession(accountId, false);
    const avatar = await session.getContactAvatar(jid, quality);
    if (!avatar) {
      throw new AppError(404, "BAD_REQUEST", "Contact not found");
    }

    return avatar;
  }

  async getConversation(accountId: string, jid: string, query: ConversationListQuery): Promise<ConversationResult> {
    const session = await this.getOrCreateSession(accountId, false);
    return session.listConversation(jid, query);
  }

  async sendTextMessage(accountId: string, jid: string, input: SendTextMessageInput): Promise<ConversationMessageRecord> {
    const session = await this.getOrCreateSession(accountId, false);
    return session.sendTextMessage(jid, input);
  }

  async shutdown(): Promise<void> {
    await Promise.all([...this.sessions.values()].map((session) => session.dispose()));
    this.sessions.clear();
    this.sqliteRepository.close();
  }

  private async summaryForAccount(accountId: string): Promise<AccountSummary> {
    const active = this.sessions.get(accountId);
    if (active) {
      const status = active.getStatus();
      return statusToSummary(status);
    }

    const persistedStatus = await this.sqliteRepository.readAccountStatus(accountId);
    if (persistedStatus) {
      return statusToSummary(persistedStatus);
    }

    const dbSummary = await this.sqliteRepository.readAccountSummary(accountId);
    if (dbSummary) {
      return dbSummary;
    }

    return defaultAccountSummary(accountId);
  }

  private async getOrCreateSession(accountId: string, createIfMissing = true): Promise<BaileysSession> {
    const normalizedAccountId = assertValidAccountId(accountId);
    const existing = this.sessions.get(normalizedAccountId);
    if (existing) {
      return existing;
    }

    const paths = this.authFileRepository.authPaths(this.config.dataDir, normalizedAccountId);
    const baseExists = await this.authFileRepository.pathExists(paths.baseDir);
    const dbExists = await this.sqliteRepository.hasAccount(normalizedAccountId);

    if (!baseExists && !dbExists && !createIfMissing) {
      throw new AppError(404, "ACCOUNT_NOT_FOUND", `Account '${normalizedAccountId}' does not exist`);
    }

    await this.authFileRepository.ensureAuthDirectory(this.config.dataDir, normalizedAccountId);
    const jidMappingStore = new JidMappingStore({
      accountId: normalizedAccountId,
      sqliteRepository: this.sqliteRepository,
      logger: this.logger.child({component: "jid-mappings", accountId: normalizedAccountId}),
      storeWriteMs: this.config.storeWriteMs
    });
    const contactStore = new ContactStore({
      accountId: normalizedAccountId,
      sqliteRepository: this.sqliteRepository,
      jidMappingStore,
      logger: this.logger.child({component: "contacts", accountId: normalizedAccountId}),
      storeWriteMs: this.config.storeWriteMs
    });
    const messageStore = new MessageStore({
      accountId: normalizedAccountId,
      sqliteRepository: this.sqliteRepository,
      jidMappingStore,
      logger: this.logger.child({component: "messages", accountId: normalizedAccountId}),
      storeWriteMs: this.config.storeWriteMs
    });
    const labelStore = new LabelStore({
      accountId: normalizedAccountId,
      sqliteRepository: this.sqliteRepository,
      logger: this.logger.child({component: "labels", accountId: normalizedAccountId}),
      storeWriteMs: this.config.storeWriteMs
    });

    const session = new BaileysSession({
      accountId: normalizedAccountId,
      authDir: paths.authDir,
      config: this.config,
      logger: this.logger.child({component: "account", accountId: normalizedAccountId}),
      authFileRepository: this.authFileRepository,
      sqliteRepository: this.sqliteRepository,
      jidMappingStore,
      contactStore,
      messageStore,
      labelStore
    });

    await session.initialize();
    this.sessions.set(normalizedAccountId, session);
    return session;
  }

  private async withAccountLock<T>(accountId: string, fn: () => Promise<T>): Promise<T> {
    const normalizedAccountId = assertValidAccountId(accountId);
    await this.acquireLock(normalizedAccountId);
    try {
      return await fn();
    } finally {
      this.releaseLock(normalizedAccountId);
    }
  }

  private async acquireLock(accountId: string): Promise<void> {
    if (!this.lockedAccounts.has(accountId)) {
      this.lockedAccounts.add(accountId);
      return;
    }

    await new Promise<void>((resolve) => {
      const queue = this.waiters.get(accountId) || [];
      queue.push(resolve);
      this.waiters.set(accountId, queue);
    });
    this.lockedAccounts.add(accountId);
  }

  private releaseLock(accountId: string): void {
    const queue = this.waiters.get(accountId);
    if (queue && queue.length > 0) {
      const next = queue.shift();
      if (queue.length === 0) {
        this.waiters.delete(accountId);
      } else {
        this.waiters.set(accountId, queue);
      }
      next?.();
      return;
    }

    this.lockedAccounts.delete(accountId);
  }
}

function statusToSummary(status: AccountStatus): AccountSummary {
  return {
    accountId: status.accountId,
    createdAt: status.createdAt,
    connectionState: status.connectionState,
    contactCount: status.contactCount,
    lastSyncCompletedAt: status.sync.completedAt
  };
}

function defaultAccountSummary(accountId: string): AccountSummary {
  return {
    accountId,
    createdAt: new Date().toISOString(),
    connectionState: "idle",
    contactCount: 0,
    lastSyncCompletedAt: null
  };
}
