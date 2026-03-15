import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pino from "pino";
import type {AppConfig} from "../src/config.js";
import type {AccountStatus, ContactRecord, ConversationMessageRecord} from "../src/types/domain.js";
import {AccountManager} from "../src/services/accountManager.js";
import {FileRepository} from "../src/services/fileRepository.js";
import {SqliteRepository} from "../src/services/sqliteRepository.js";

describe("AccountManager SQLite migration", () => {
  let tempDir: string;
  let fileRepository: FileRepository;
  let sqliteRepository: SqliteRepository;
  let manager: AccountManager;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "wapp-account-manager-"));
    fileRepository = new FileRepository(pino({level: "silent"}));
    sqliteRepository = new SqliteRepository(path.join(tempDir, "app.sqlite"), pino({level: "silent"}));
    manager = new AccountManager(testConfig(tempDir), pino({level: "silent"}), fileRepository, sqliteRepository);
  });

  afterEach(async () => {
    await manager.shutdown();
    await fs.rm(tempDir, {recursive: true, force: true});
  });

  it("imports legacy JSON and state into SQLite on initialize", async () => {
    const accountId = "legacy-import";
    const paths = await fileRepository.ensureAccountDirectories(tempDir, accountId);
    await fileRepository.writeJsonAtomic(paths.contactsFile, {
      items: [sampleContact(accountId)],
      updatedAt: "2026-03-15T10:05:00.000Z"
    });
    await fileRepository.writeJsonAtomic(paths.jidMappingsFile, {
      items: [{lid: "legacy-user@lid", pn: "15551234567@s.whatsapp.net"}],
      updatedAt: "2026-03-15T10:05:00.000Z"
    });
    await fileRepository.writeJsonAtomic(paths.messagesFile, {
      chats: {
        "15551234567@s.whatsapp.net": [sampleMessage(accountId)]
      },
      updatedAt: "2026-03-15T10:05:00.000Z"
    });
    await fileRepository.writeJsonAtomic(paths.labelsFile, {
      labels: [{id: "vip", name: "VIP", color: 3, deleted: false, predefinedId: "1"}],
      chatAssociations: [{chatId: "15551234567@s.whatsapp.net", labelIds: ["vip"]}],
      updatedAt: "2026-03-15T10:05:00.000Z"
    });
    await fileRepository.writeJsonAtomic(paths.stateFile, sampleStatus(accountId));

    await manager.initialize();

    expect(await sqliteRepository.hasAccount(accountId)).toBe(true);
    expect((await sqliteRepository.readContacts(accountId)).map((item) => item.jid)).toEqual([
      "15551234567@s.whatsapp.net"
    ]);
    expect(await sqliteRepository.readJidMappings(accountId)).toEqual([
      {lid: "legacy-user@lid", pn: "15551234567@s.whatsapp.net"}
    ]);
    expect((await sqliteRepository.readMessages(accountId)).map((item) => item.messageId)).toEqual(["m-1"]);
    expect(await sqliteRepository.readLabels(accountId)).toEqual({
      labels: [{id: "vip", name: "VIP", color: 3, deleted: false, predefinedId: "1"}],
      chatAssociations: [{chatId: "15551234567@s.whatsapp.net", labelIds: ["vip"]}]
    });
    expect((await sqliteRepository.readAccountStatus(accountId))?.contactCount).toBe(1);
  });

  it("does not overwrite existing SQLite data during legacy import scan", async () => {
    const accountId = "skip-import";
    await sqliteRepository.initialize();
    await sqliteRepository.replaceContactsSnapshot(accountId, [sampleContact(accountId)]);
    await sqliteRepository.writeAccountStatus(sampleStatus(accountId));

    const paths = await fileRepository.ensureAccountDirectories(tempDir, accountId);
    await fileRepository.writeJsonAtomic(paths.contactsFile, {
      items: [
        {
          ...sampleContact(accountId),
          jid: "19998887777@s.whatsapp.net",
          phoneNumber: "19998887777",
          displayName: "Legacy Should Not Win",
          notify: "Legacy Should Not Win"
        }
      ],
      updatedAt: "2026-03-15T10:05:00.000Z"
    });

    await manager.initialize();

    expect((await sqliteRepository.readContacts(accountId)).map((item) => item.jid)).toEqual([
      "15551234567@s.whatsapp.net"
    ]);
  });

  it("keeps auth-only accounts visible even without a SQLite row", async () => {
    const accountId = "auth-only";
    await fileRepository.ensureAccountDirectories(tempDir, accountId);

    await manager.initialize();

    expect(await sqliteRepository.hasAccount(accountId)).toBe(false);

    const summaries = await manager.listAccounts();
    expect(summaries.map((item) => item.accountId)).toContain(accountId);
    expect(summaries.find((item) => item.accountId === accountId)).toMatchObject({
      accountId,
      connectionState: "idle",
      contactCount: 0,
      lastSyncCompletedAt: null
    });
  });
});

function testConfig(dataDir: string): AppConfig {
  return {
    nodeEnv: "test",
    port: 3333,
    apiKey: "secret",
    corsOrigin: "*",
    dataDir,
    storeWriteMs: 5,
    syncQuietWindowMs: 2_000,
    syncTimeoutMs: 30_000,
    logLevel: "silent",
    logPretty: false,
    logHttpBody: false,
    logBaileysEvents: false,
    logBaileysEventPayloads: false,
    logFile: null,
    logRedactSensitive: true
  };
}

function sampleContact(accountId: string): ContactRecord {
  return {
    accountId,
    jid: "15551234567@s.whatsapp.net",
    phoneNumber: "15551234567",
    displayName: "Alice",
    notify: "Alice",
    verifiedName: null,
    isBusiness: false,
    isGroup: false,
    isMe: false,
    lastActivityAt: "2026-03-15T10:01:00.000Z",
    lastMessagePreview: "hello",
    lastMessageType: "conversation",
    lastMessageFromMe: false,
    updatedAt: "2026-03-15T10:02:00.000Z",
    source: "contacts_upsert"
  };
}

function sampleMessage(accountId: string): ConversationMessageRecord {
  return {
    accountId,
    chatJid: "15551234567@s.whatsapp.net",
    messageId: "m-1",
    senderJid: "15551234567@s.whatsapp.net",
    fromMe: false,
    timestamp: "2026-03-15T10:00:00.000Z",
    text: "hello",
    messageType: "conversation",
    source: "messages_upsert"
  };
}

function sampleStatus(accountId: string): AccountStatus {
  return {
    accountId,
    createdAt: "2026-03-15T10:00:00.000Z",
    connectionState: "idle",
    isConnected: false,
    qr: null,
    qrDataUrl: null,
    qrUpdatedAt: null,
    lastConnectedAt: null,
    lastDisconnectedAt: null,
    lastError: null,
    contactCount: 1,
    sync: {
      syncRunId: null,
      status: "completed",
      startedAt: "2026-03-15T10:00:00.000Z",
      completedAt: "2026-03-15T10:05:00.000Z",
      durationMs: 5_000,
      contactsWritten: 1,
      eventsObserved: 1,
      error: null
    },
    updatedAt: "2026-03-15T10:05:00.000Z"
  };
}
