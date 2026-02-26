import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pino from "pino";
import "../src/runtime/polyfills.js";
import {FileRepository} from "../src/services/fileRepository.js";
import {MessageStore} from "../src/services/messageStore.js";

describe("MessageStore", () => {
  let tempDir: string;
  let messagesFile: string;
  let store: MessageStore;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "wapp-message-store-"));
    messagesFile = path.join(tempDir, "messages.json");
    const fileRepository = new FileRepository(pino({level: "silent"}));
    store = new MessageStore({
      accountId: "acct1",
      messagesFile,
      fileRepository,
      logger: pino({level: "silent"}),
      storeWriteMs: 5
    });
    await store.load();
  });

  afterEach(async () => {
    await store.flush();
    store.dispose();
    await fs.rm(tempDir, {recursive: true, force: true});
  });

  it("extracts best-effort name from inbound direct message pushName", async () => {
    const result = await store.upsertRawMessages(
      [
        rawMessage({
          key: {id: "m1", remoteJid: "12345@s.whatsapp.net", fromMe: false},
          pushName: "Alice Push",
          messageTimestamp: 1700000000
        })
      ],
      "messages_upsert"
    );

    expect(result.latestActivities).toHaveLength(1);
    expect(result.latestActivities[0].jid).toBe("12345@s.whatsapp.net");
    expect(result.latestActivities[0].bestEffortDisplayName).toBe("Alice Push");
  });

  it("rejects numeric-only best-effort name candidates", async () => {
    const result = await store.upsertRawMessages(
      [
        rawMessage({
          key: {id: "m1", remoteJid: "12345@s.whatsapp.net", fromMe: false},
          pushName: "12345",
          messageTimestamp: 1700000001
        })
      ],
      "messages_upsert"
    );

    expect(result.latestActivities[0].bestEffortDisplayName).toBeUndefined();
  });

  it("rejects candidates equal to the chat JID localpart", async () => {
    const result = await store.upsertRawMessages(
      [
        rawMessage({
          key: {id: "m1", remoteJid: "alice123@s.whatsapp.net", fromMe: false},
          pushName: "alice123",
          messageTimestamp: 1700000002
        })
      ],
      "messages_upsert"
    );

    expect(result.latestActivities[0].bestEffortDisplayName).toBeUndefined();
  });

  it("does not emit best-effort names for messages from self", async () => {
    const result = await store.upsertRawMessages(
      [
        rawMessage({
          key: {id: "m1", remoteJid: "12345@s.whatsapp.net", fromMe: true},
          pushName: "My Own Name",
          messageTimestamp: 1700000003
        })
      ],
      "messages_upsert"
    );

    expect(result.latestActivities[0].bestEffortDisplayName).toBeUndefined();
  });

  it("does not emit best-effort names for group chats", async () => {
    const result = await store.upsertRawMessages(
      [
        rawMessage({
          key: {id: "m1", remoteJid: "120363012345678901@g.us", fromMe: false},
          pushName: "Participant Name",
          messageTimestamp: 1700000004
        })
      ],
      "messages_upsert"
    );

    expect(result.latestActivities[0].jid).toBe("120363012345678901@g.us");
    expect(result.latestActivities[0].bestEffortDisplayName).toBeUndefined();
  });

  it("preserves an older valid candidate when the newest message lacks one", async () => {
    const result = await store.upsertRawMessages(
      [
        rawMessage({
          key: {id: "m-new", remoteJid: "12345@s.whatsapp.net", fromMe: false},
          messageTimestamp: 1700000010,
          message: {conversation: "latest"}
        }),
        rawMessage({
          key: {id: "m-old", remoteJid: "12345@s.whatsapp.net", fromMe: false},
          pushName: "Alice Push",
          messageTimestamp: 1700000009,
          message: {conversation: "older"}
        })
      ],
      "messages_upsert"
    );

    expect(result.latestActivities).toHaveLength(1);
    expect(result.latestActivities[0].jid).toBe("12345@s.whatsapp.net");
    expect(result.latestActivities[0].bestEffortDisplayName).toBe("Alice Push");
    expect(result.latestActivities[0].lastMessagePreview).toBe("latest");
  });
});

function rawMessage(overrides: Record<string, any> = {}): Record<string, any> {
  const baseKey = {
    id: "m1",
    remoteJid: "12345@s.whatsapp.net",
    fromMe: false
  };
  const baseMessage = {conversation: "hello"};
  const {key: rawOverrideKey, message: rawOverrideMessage, ...restOverrides} = overrides;
  const overrideKey = (rawOverrideKey && typeof rawOverrideKey === "object") ? rawOverrideKey : {};
  const overrideMessageProvided = Object.prototype.hasOwnProperty.call(overrides, "message");

  return {
    key: {...baseKey, ...overrideKey},
    messageTimestamp: 1700000000,
    message: overrideMessageProvided ? rawOverrideMessage : baseMessage,
    ...restOverrides
  };
}
