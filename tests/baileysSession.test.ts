import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {jest} from "@jest/globals";
import pino from "pino";
import "../src/runtime/polyfills.js";
import type {AppConfig} from "../src/config.js";
import {AuthFileRepository} from "../src/services/authFileRepository.js";
import {BaileysSession} from "../src/services/baileysSession.js";
import {ContactStore} from "../src/services/contactStore.js";
import {JidMappingStore} from "../src/services/jidMappingStore.js";
import {LabelStore} from "../src/services/labelStore.js";
import {MessageStore} from "../src/services/messageStore.js";
import {SqliteRepository} from "../src/services/sqliteRepository.js";

describe("BaileysSession", () => {
  let tempDir: string;
  let config: AppConfig;
  let authFileRepository: AuthFileRepository;
  let sqliteRepository: SqliteRepository;
  let jidMappingStore: JidMappingStore;
  let contactStore: ContactStore;
  let messageStore: MessageStore;
  let labelStore: LabelStore;
  let session: BaileysSession;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "wapp-baileys-session-"));
    config = testConfig(tempDir);
    authFileRepository = new AuthFileRepository(pino({level: "silent"}));
    sqliteRepository = new SqliteRepository(path.join(tempDir, "app.sqlite"), pino({level: "silent"}));
    await sqliteRepository.initialize();
    await authFileRepository.ensureAuthDirectory(tempDir, "acct1");

    jidMappingStore = new JidMappingStore({
      accountId: "acct1",
      sqliteRepository,
      logger: pino({level: "silent"}),
      storeWriteMs: 5
    });
    contactStore = new ContactStore({
      accountId: "acct1",
      sqliteRepository,
      jidMappingStore,
      logger: pino({level: "silent"}),
      storeWriteMs: 5
    });
    messageStore = new MessageStore({
      accountId: "acct1",
      sqliteRepository,
      jidMappingStore,
      logger: pino({level: "silent"}),
      storeWriteMs: 5
    });
    labelStore = new LabelStore({
      accountId: "acct1",
      sqliteRepository,
      logger: pino({level: "silent"}),
      storeWriteMs: 5
    });

    session = new BaileysSession({
      accountId: "acct1",
      authDir: path.join(tempDir, "accounts", "acct1", "auth"),
      config,
      logger: pino({level: "silent"}),
      authFileRepository,
      sqliteRepository,
      jidMappingStore,
      contactStore,
      messageStore,
      labelStore
    });
    await session.initialize();
  });

  afterEach(async () => {
    await session.dispose();
    sqliteRepository.close();
    await fs.rm(tempDir, {recursive: true, force: true});
  });

  it("checks whether a jid exists on WhatsApp via onWhatsApp", async () => {
    const onWhatsApp = jest.fn(async (jid: string) => [{exists: true, jid}]);

    setConnectedSocket(session, {onWhatsApp});

    const result = await session.checkContactOnWhatsApp("15551234567@s.whatsapp.net");

    expect(onWhatsApp).toHaveBeenCalledWith("15551234567@s.whatsapp.net");
    expect(result).toEqual({
      exists: true,
      jid: "15551234567@s.whatsapp.net"
    });
  });

  it("sends to an explicit PN JID and returns a normalized sent message", async () => {
    await contactStore.upsertRawContacts(
      [{id: "15551234567@s.whatsapp.net", name: "Alice", phoneNumber: "15551234567"}],
      "contacts_upsert"
    );

    const sendMessage = jest.fn(async (jid: string, payload: {text: string}) => ({
      key: {id: "m-pn-1", remoteJid: jid, fromMe: true},
      messageTimestamp: 1700000300,
      message: {conversation: payload.text}
    }));

    setConnectedSocket(session, {sendMessage});

    const message = await session.sendTextMessage("15551234567@s.whatsapp.net", {text: "hola"});

    expect(sendMessage).toHaveBeenCalledWith("15551234567@s.whatsapp.net", {text: "hola"});
    expect(message).toMatchObject({
      accountId: "acct1",
      chatJid: "15551234567@s.whatsapp.net",
      messageId: "m-pn-1",
      fromMe: true,
      text: "hola",
      messageType: "conversation",
      source: "api_send"
    });
  });

  it("canonicalizes a LID contact JID and updates conversation and contact activity", async () => {
    await contactStore.upsertRawContacts(
      [{id: "lid-contact@lid", name: "Alice", phoneNumber: "15551234567"}],
      "contacts_upsert"
    );

    const sendMessage = jest.fn(async (jid: string, payload: {text: string}) => ({
      key: {id: "m-lid-1", remoteJid: jid, fromMe: true},
      messageTimestamp: 1700000400,
      message: {conversation: payload.text}
    }));

    setConnectedSocket(session, {sendMessage});

    const message = await session.sendTextMessage("lid-contact@lid", {text: "hola desde lid"});

    expect(sendMessage).toHaveBeenCalledWith("15551234567@s.whatsapp.net", {text: "hola desde lid"});
    expect(message.chatJid).toBe("15551234567@s.whatsapp.net");

    const conversation = session.listConversation("15551234567@s.whatsapp.net", {limit: 10});
    expect(conversation.items).toEqual([
      expect.objectContaining({
        messageId: "m-lid-1",
        chatJid: "15551234567@s.whatsapp.net",
        fromMe: true,
        text: "hola desde lid",
        source: "api_send"
      })
    ]);

    const contact = session.getContact("lid-contact@lid");
    expect(contact).toMatchObject({
      jid: "15551234567@s.whatsapp.net",
      lastMessagePreview: "hola desde lid",
      lastMessageType: "conversation",
      lastMessageFromMe: true
    });
    expect(contact?.lastActivityAt).toBeTruthy();
  });
});

function setConnectedSocket(session: BaileysSession, socketOverrides: Record<string, unknown>): void {
  const currentStatus = session.getStatus();
  (session as any).status = {
    ...currentStatus,
    connectionState: "open",
    isConnected: true
  };
  (session as any).socket = {
    ...socketOverrides,
    signalRepository: {
      lidMapping: {
        getPNForLID: jest.fn(async () => null)
      }
    }
  };
}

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
