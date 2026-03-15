import path from "node:path";
import Database from "better-sqlite3";
import type {Logger} from "pino";
import type {AccountStatus, AccountSummary, ContactRecord, ConversationMessageRecord} from "../types/domain.js";
import {nowIso} from "../utils/time.js";
import {FileRepository} from "./fileRepository.js";

type AccountRow = {
  account_id: string;
  created_at: string;
  connection_state: AccountSummary["connectionState"];
  contact_count: number;
  last_sync_completed_at: string | null;
  updated_at: string;
  status_json: string | null;
};

type ContactRow = {
  jid: string;
  phone_number: string | null;
  display_name: string | null;
  notify: string | null;
  verified_name: string | null;
  is_business: number;
  is_group: number;
  is_me: number;
  last_activity_at: string | null;
  last_message_preview: string | null;
  last_message_type: string | null;
  last_message_from_me: number | null;
  updated_at: string;
  source: ContactRecord["source"];
};

type JidMappingRow = {
  lid: string;
  pn: string;
};

type MessageRow = {
  chat_jid: string;
  message_id: string;
  sender_jid: string | null;
  from_me: number;
  timestamp: string;
  text: string | null;
  message_type: string;
  source: ConversationMessageRecord["source"];
};

type LabelRow = {
  id: string;
  name: string;
  color: number | null;
  deleted: number;
  predefined_id: string | null;
};

type LabelAssociationRow = {
  chat_id: string;
  label_id: string;
};

export interface LabelSnapshot {
  labels: Array<{
    id: string;
    name: string;
    color: number | null;
    deleted: boolean;
    predefinedId: string | null;
  }>;
  chatAssociations: Array<{chatId: string; labelIds: string[]}>;
}

export interface LegacyAccountSnapshot {
  contacts: ContactRecord[];
  jidMappings: Array<{lid: string; pn: string}>;
  messages: ConversationMessageRecord[];
  labels: LabelSnapshot;
  status: AccountStatus | null;
}

export class SqliteRepository {
  private db: Database.Database | null = null;

  constructor(
    private readonly dbFile: string,
    private readonly logger: Logger
  ) {}

  async initialize(): Promise<void> {
    if (this.db) {
      return;
    }

    const startedAt = Date.now();
    const dirPath = path.dirname(this.dbFile);
    const fileRepository = new FileRepository(this.logger);
    await fileRepository.ensureDir(dirPath);

    const db = new Database(this.dbFile);
    db.pragma("journal_mode = WAL");
    db.pragma("foreign_keys = ON");
    db.pragma("user_version = 1");
    db.exec(`
      CREATE TABLE IF NOT EXISTS accounts (
        account_id TEXT PRIMARY KEY,
        created_at TEXT NOT NULL,
        connection_state TEXT NOT NULL,
        contact_count INTEGER NOT NULL DEFAULT 0,
        last_sync_completed_at TEXT,
        updated_at TEXT NOT NULL,
        status_json TEXT
      );

      CREATE TABLE IF NOT EXISTS contacts (
        account_id TEXT NOT NULL,
        jid TEXT NOT NULL,
        phone_number TEXT,
        display_name TEXT,
        notify TEXT,
        verified_name TEXT,
        is_business INTEGER NOT NULL,
        is_group INTEGER NOT NULL,
        is_me INTEGER NOT NULL,
        last_activity_at TEXT,
        last_message_preview TEXT,
        last_message_type TEXT,
        last_message_from_me INTEGER,
        updated_at TEXT NOT NULL,
        source TEXT NOT NULL,
        PRIMARY KEY (account_id, jid),
        FOREIGN KEY (account_id) REFERENCES accounts(account_id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_contacts_account_last_activity
        ON contacts(account_id, last_activity_at DESC, jid);
      CREATE INDEX IF NOT EXISTS idx_contacts_account_updated_at
        ON contacts(account_id, updated_at, jid);

      CREATE TABLE IF NOT EXISTS jid_mappings (
        account_id TEXT NOT NULL,
        lid TEXT NOT NULL,
        pn TEXT NOT NULL,
        PRIMARY KEY (account_id, lid),
        FOREIGN KEY (account_id) REFERENCES accounts(account_id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_jid_mappings_account_pn
        ON jid_mappings(account_id, pn, lid);

      CREATE TABLE IF NOT EXISTS messages (
        account_id TEXT NOT NULL,
        chat_jid TEXT NOT NULL,
        message_id TEXT NOT NULL,
        sender_jid TEXT,
        from_me INTEGER NOT NULL,
        timestamp TEXT NOT NULL,
        text TEXT,
        message_type TEXT NOT NULL,
        source TEXT NOT NULL,
        PRIMARY KEY (account_id, chat_jid, message_id),
        FOREIGN KEY (account_id) REFERENCES accounts(account_id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_messages_account_chat_timestamp
        ON messages(account_id, chat_jid, timestamp, message_id);

      CREATE TABLE IF NOT EXISTS labels (
        account_id TEXT NOT NULL,
        id TEXT NOT NULL,
        name TEXT NOT NULL,
        color INTEGER,
        deleted INTEGER NOT NULL,
        predefined_id TEXT,
        PRIMARY KEY (account_id, id),
        FOREIGN KEY (account_id) REFERENCES accounts(account_id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS label_chat_associations (
        account_id TEXT NOT NULL,
        chat_id TEXT NOT NULL,
        label_id TEXT NOT NULL,
        PRIMARY KEY (account_id, chat_id, label_id),
        FOREIGN KEY (account_id, label_id) REFERENCES labels(account_id, id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_label_chat_associations_account_chat
        ON label_chat_associations(account_id, chat_id, label_id);
    `);

    this.db = db;
    this.logger.debug(
      {dbFile: this.dbFile, durationMs: Date.now() - startedAt},
      "Initialized SQLite repository"
    );
  }

  close(): void {
    if (!this.db) {
      return;
    }

    this.db.close();
    this.db = null;
  }

  async listAccountIds(): Promise<string[]> {
    const rows = this.requireDb()
      .prepare("SELECT account_id FROM accounts ORDER BY account_id ASC")
      .all() as Array<{account_id: string}>;
    return rows.map((row) => row.account_id);
  }

  async hasAccount(accountId: string): Promise<boolean> {
    const row = this.requireDb()
      .prepare("SELECT 1 FROM accounts WHERE account_id = ? LIMIT 1")
      .get(accountId) as {1: number} | undefined;
    return Boolean(row);
  }

  async readAccountSummary(accountId: string): Promise<AccountSummary | null> {
    const row = this.requireDb()
      .prepare(`
        SELECT account_id, created_at, connection_state, contact_count, last_sync_completed_at
        FROM accounts
        WHERE account_id = ?
      `)
      .get(accountId) as AccountRow | undefined;

    if (!row) {
      return null;
    }

    return {
      accountId: row.account_id,
      createdAt: row.created_at,
      connectionState: row.connection_state,
      contactCount: row.contact_count,
      lastSyncCompletedAt: row.last_sync_completed_at
    };
  }

  async readAccountStatus(accountId: string): Promise<AccountStatus | null> {
    const row = this.requireDb()
      .prepare("SELECT status_json FROM accounts WHERE account_id = ?")
      .get(accountId) as Pick<AccountRow, "status_json"> | undefined;

    if (!row?.status_json) {
      return null;
    }

    return JSON.parse(row.status_json) as AccountStatus;
  }

  async writeAccountStatus(status: AccountStatus): Promise<void> {
    const db = this.requireDb();
    const now = nowIso();

    db.transaction((nextStatus: AccountStatus) => {
      this.ensureAccountRow(nextStatus.accountId, nextStatus.createdAt || now);
      db.prepare(`
        UPDATE accounts
        SET created_at = ?,
            connection_state = ?,
            contact_count = ?,
            last_sync_completed_at = ?,
            updated_at = ?,
            status_json = ?
        WHERE account_id = ?
      `).run(
        nextStatus.createdAt,
        nextStatus.connectionState,
        nextStatus.contactCount,
        nextStatus.sync.completedAt,
        nextStatus.updatedAt,
        JSON.stringify(nextStatus),
        nextStatus.accountId
      );
    })(status);
  }

  async readContacts(accountId: string): Promise<ContactRecord[]> {
    const rows = this.requireDb()
      .prepare(`
        SELECT jid, phone_number, display_name, notify, verified_name, is_business, is_group, is_me,
               last_activity_at, last_message_preview, last_message_type, last_message_from_me,
               updated_at, source
        FROM contacts
        WHERE account_id = ?
      `)
      .all(accountId) as ContactRow[];

    return rows.map((row) => ({
      accountId,
      jid: row.jid,
      phoneNumber: row.phone_number,
      displayName: row.display_name,
      notify: row.notify,
      verifiedName: row.verified_name,
      isBusiness: fromDbBoolean(row.is_business),
      isGroup: fromDbBoolean(row.is_group),
      isMe: fromDbBoolean(row.is_me),
      lastActivityAt: row.last_activity_at,
      lastMessagePreview: row.last_message_preview,
      lastMessageType: row.last_message_type,
      lastMessageFromMe: fromNullableDbBoolean(row.last_message_from_me),
      updatedAt: row.updated_at,
      source: row.source
    }));
  }

  async replaceContactsSnapshot(accountId: string, items: ContactRecord[]): Promise<number> {
    const db = this.requireDb();
    const executedAt = nowIso();

    db.transaction((nextItems: ContactRecord[]) => {
      this.ensureAccountRow(accountId, executedAt);
      db.prepare("DELETE FROM contacts WHERE account_id = ?").run(accountId);

      const insert = db.prepare(`
        INSERT INTO contacts (
          account_id, jid, phone_number, display_name, notify, verified_name, is_business, is_group, is_me,
          last_activity_at, last_message_preview, last_message_type, last_message_from_me, updated_at, source
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      for (const item of nextItems) {
        insert.run(
          accountId,
          item.jid,
          item.phoneNumber,
          item.displayName,
          item.notify,
          item.verifiedName,
          toDbBoolean(item.isBusiness),
          toDbBoolean(item.isGroup),
          toDbBoolean(item.isMe),
          item.lastActivityAt,
          item.lastMessagePreview,
          item.lastMessageType,
          toNullableDbBoolean(item.lastMessageFromMe),
          item.updatedAt,
          item.source
        );
      }

      db.prepare(`
        UPDATE accounts
        SET contact_count = ?, updated_at = ?
        WHERE account_id = ?
      `).run(nextItems.length, executedAt, accountId);
    })(items);

    return items.length;
  }

  async readJidMappings(accountId: string): Promise<Array<{lid: string; pn: string}>> {
    const rows = this.requireDb()
      .prepare(`
        SELECT lid, pn
        FROM jid_mappings
        WHERE account_id = ?
        ORDER BY lid ASC
      `)
      .all(accountId) as JidMappingRow[];

    return rows.map((row) => ({lid: row.lid, pn: row.pn}));
  }

  async replaceJidMappingsSnapshot(accountId: string, items: Array<{lid: string; pn: string}>): Promise<number> {
    const db = this.requireDb();

    db.transaction((nextItems: Array<{lid: string; pn: string}>) => {
      this.ensureAccountRow(accountId, nowIso());
      db.prepare("DELETE FROM jid_mappings WHERE account_id = ?").run(accountId);

      const insert = db.prepare(`
        INSERT INTO jid_mappings (account_id, lid, pn)
        VALUES (?, ?, ?)
      `);

      for (const item of nextItems) {
        insert.run(accountId, item.lid, item.pn);
      }
    })(items);

    return items.length;
  }

  async readMessages(accountId: string): Promise<ConversationMessageRecord[]> {
    const rows = this.requireDb()
      .prepare(`
        SELECT chat_jid, message_id, sender_jid, from_me, timestamp, text, message_type, source
        FROM messages
        WHERE account_id = ?
        ORDER BY chat_jid ASC, timestamp ASC, message_id ASC
      `)
      .all(accountId) as MessageRow[];

    return rows.map((row) => ({
      accountId,
      chatJid: row.chat_jid,
      messageId: row.message_id,
      senderJid: row.sender_jid,
      fromMe: fromDbBoolean(row.from_me),
      timestamp: row.timestamp,
      text: row.text,
      messageType: row.message_type,
      source: row.source
    }));
  }

  async replaceMessagesSnapshot(accountId: string, items: ConversationMessageRecord[]): Promise<number> {
    const db = this.requireDb();

    db.transaction((nextItems: ConversationMessageRecord[]) => {
      this.ensureAccountRow(accountId, nowIso());
      db.prepare("DELETE FROM messages WHERE account_id = ?").run(accountId);

      const insert = db.prepare(`
        INSERT INTO messages (
          account_id, chat_jid, message_id, sender_jid, from_me, timestamp, text, message_type, source
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      for (const item of nextItems) {
        insert.run(
          accountId,
          item.chatJid,
          item.messageId,
          item.senderJid,
          toDbBoolean(item.fromMe),
          item.timestamp,
          item.text,
          item.messageType,
          item.source
        );
      }
    })(items);

    return items.length;
  }

  async readLabels(accountId: string): Promise<LabelSnapshot> {
    const db = this.requireDb();
    const labelRows = db.prepare(`
      SELECT id, name, color, deleted, predefined_id
      FROM labels
      WHERE account_id = ?
      ORDER BY id ASC
    `).all(accountId) as LabelRow[];

    const associationRows = db.prepare(`
      SELECT chat_id, label_id
      FROM label_chat_associations
      WHERE account_id = ?
      ORDER BY chat_id ASC, label_id ASC
    `).all(accountId) as LabelAssociationRow[];

    const byChatId = new Map<string, string[]>();
    for (const row of associationRows) {
      const labelIds = byChatId.get(row.chat_id) || [];
      labelIds.push(row.label_id);
      byChatId.set(row.chat_id, labelIds);
    }

    return {
      labels: labelRows.map((row) => ({
        id: row.id,
        name: row.name,
        color: row.color,
        deleted: fromDbBoolean(row.deleted),
        predefinedId: row.predefined_id
      })),
      chatAssociations: [...byChatId.entries()].map(([chatId, labelIds]) => ({
        chatId,
        labelIds
      }))
    };
  }

  async replaceLabelsSnapshot(accountId: string, snapshot: LabelSnapshot): Promise<{labels: number; chats: number}> {
    const db = this.requireDb();

    db.transaction((nextSnapshot: LabelSnapshot) => {
      this.ensureAccountRow(accountId, nowIso());
      db.prepare("DELETE FROM label_chat_associations WHERE account_id = ?").run(accountId);
      db.prepare("DELETE FROM labels WHERE account_id = ?").run(accountId);

      const insertLabel = db.prepare(`
        INSERT INTO labels (account_id, id, name, color, deleted, predefined_id)
        VALUES (?, ?, ?, ?, ?, ?)
      `);
      for (const label of nextSnapshot.labels) {
        insertLabel.run(
          accountId,
          label.id,
          label.name,
          label.color,
          toDbBoolean(label.deleted),
          label.predefinedId
        );
      }

      const insertAssociation = db.prepare(`
        INSERT INTO label_chat_associations (account_id, chat_id, label_id)
        VALUES (?, ?, ?)
      `);
      for (const association of nextSnapshot.chatAssociations) {
        for (const labelId of association.labelIds) {
          insertAssociation.run(accountId, association.chatId, labelId);
        }
      }
    })(snapshot);

    return {
      labels: snapshot.labels.length,
      chats: snapshot.chatAssociations.length
    };
  }

  async importLegacyAccount(accountId: string, snapshot: LegacyAccountSnapshot): Promise<boolean> {
    const hasData = Boolean(
      snapshot.status
      || snapshot.contacts.length > 0
      || snapshot.jidMappings.length > 0
      || snapshot.messages.length > 0
      || snapshot.labels.labels.length > 0
      || snapshot.labels.chatAssociations.length > 0
    );

    if (!hasData) {
      return false;
    }

    const db = this.requireDb();
    const now = nowIso();

    db.transaction((nextSnapshot: LegacyAccountSnapshot) => {
      const createdAt = nextSnapshot.status?.createdAt || now;
      this.ensureAccountRow(accountId, createdAt);
      db.prepare("DELETE FROM label_chat_associations WHERE account_id = ?").run(accountId);
      db.prepare("DELETE FROM labels WHERE account_id = ?").run(accountId);
      db.prepare("DELETE FROM messages WHERE account_id = ?").run(accountId);
      db.prepare("DELETE FROM jid_mappings WHERE account_id = ?").run(accountId);
      db.prepare("DELETE FROM contacts WHERE account_id = ?").run(accountId);

      if (nextSnapshot.contacts.length > 0) {
        const insertContact = db.prepare(`
          INSERT INTO contacts (
            account_id, jid, phone_number, display_name, notify, verified_name, is_business, is_group, is_me,
            last_activity_at, last_message_preview, last_message_type, last_message_from_me, updated_at, source
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const item of nextSnapshot.contacts) {
          insertContact.run(
            accountId,
            item.jid,
            item.phoneNumber,
            item.displayName,
            item.notify,
            item.verifiedName,
            toDbBoolean(item.isBusiness),
            toDbBoolean(item.isGroup),
            toDbBoolean(item.isMe),
            item.lastActivityAt,
            item.lastMessagePreview,
            item.lastMessageType,
            toNullableDbBoolean(item.lastMessageFromMe),
            item.updatedAt,
            item.source
          );
        }
      }

      if (nextSnapshot.jidMappings.length > 0) {
        const insertMapping = db.prepare(`
          INSERT INTO jid_mappings (account_id, lid, pn)
          VALUES (?, ?, ?)
        `);
        for (const item of nextSnapshot.jidMappings) {
          insertMapping.run(accountId, item.lid, item.pn);
        }
      }

      if (nextSnapshot.messages.length > 0) {
        const insertMessage = db.prepare(`
          INSERT INTO messages (
            account_id, chat_jid, message_id, sender_jid, from_me, timestamp, text, message_type, source
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const item of nextSnapshot.messages) {
          insertMessage.run(
            accountId,
            item.chatJid,
            item.messageId,
            item.senderJid,
            toDbBoolean(item.fromMe),
            item.timestamp,
            item.text,
            item.messageType,
            item.source
          );
        }
      }

      if (nextSnapshot.labels.labels.length > 0) {
        const insertLabel = db.prepare(`
          INSERT INTO labels (account_id, id, name, color, deleted, predefined_id)
          VALUES (?, ?, ?, ?, ?, ?)
        `);
        for (const item of nextSnapshot.labels.labels) {
          insertLabel.run(
            accountId,
            item.id,
            item.name,
            item.color,
            toDbBoolean(item.deleted),
            item.predefinedId
          );
        }
      }

      if (nextSnapshot.labels.chatAssociations.length > 0) {
        const insertAssociation = db.prepare(`
          INSERT INTO label_chat_associations (account_id, chat_id, label_id)
          VALUES (?, ?, ?)
        `);
        for (const association of nextSnapshot.labels.chatAssociations) {
          for (const labelId of association.labelIds) {
            insertAssociation.run(accountId, association.chatId, labelId);
          }
        }
      }

      const importedStatus = nextSnapshot.status
        ? {
            ...nextSnapshot.status,
            contactCount: nextSnapshot.contacts.length,
            updatedAt: nextSnapshot.status.updatedAt || now
          }
        : null;

      db.prepare(`
        UPDATE accounts
        SET created_at = ?,
            connection_state = ?,
            contact_count = ?,
            last_sync_completed_at = ?,
            updated_at = ?,
            status_json = ?
        WHERE account_id = ?
      `).run(
        importedStatus?.createdAt || createdAt,
        importedStatus?.connectionState || "idle",
        nextSnapshot.contacts.length,
        importedStatus?.sync.completedAt || null,
        importedStatus?.updatedAt || now,
        importedStatus ? JSON.stringify(importedStatus) : null,
        accountId
      );
    })(snapshot);

    this.logger.info(
      {
        accountId,
        contacts: snapshot.contacts.length,
        mappings: snapshot.jidMappings.length,
        messages: snapshot.messages.length,
        labels: snapshot.labels.labels.length,
        chatsWithLabels: snapshot.labels.chatAssociations.length,
        hasStatus: Boolean(snapshot.status)
      },
      "Imported legacy account data into SQLite"
    );

    return true;
  }

  private requireDb(): Database.Database {
    if (!this.db) {
      throw new Error("SQLite repository is not initialized");
    }

    return this.db;
  }

  private ensureAccountRow(accountId: string, createdAt: string): void {
    this.requireDb().prepare(`
      INSERT INTO accounts (
        account_id, created_at, connection_state, contact_count, last_sync_completed_at, updated_at, status_json
      ) VALUES (?, ?, 'idle', 0, NULL, ?, NULL)
      ON CONFLICT(account_id) DO NOTHING
    `).run(accountId, createdAt, nowIso());
  }
}

function toDbBoolean(value: boolean): number {
  return value ? 1 : 0;
}

function toNullableDbBoolean(value: boolean | null): number | null {
  if (value === null) {
    return null;
  }

  return value ? 1 : 0;
}

function fromDbBoolean(value: number): boolean {
  return value === 1;
}

function fromNullableDbBoolean(value: number | null): boolean | null {
  if (value === null) {
    return null;
  }

  return value === 1;
}
