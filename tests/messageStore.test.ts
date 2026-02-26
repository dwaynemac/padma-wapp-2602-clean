import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pino from "pino";
import "../src/runtime/polyfills.js";
import {FileRepository} from "../src/services/fileRepository.js";
import {JidMappingStore} from "../src/services/jidMappingStore.js";
import {MessageStore} from "../src/services/messageStore.js";

describe("MessageStore", () => {
  let tempDir: string;
  let jidMappingsFile: string;
  let messagesFile: string;
  let mappingStore: JidMappingStore;
  let store: MessageStore;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "wapp-message-store-"));
    jidMappingsFile = path.join(tempDir, "jid-mappings.json");
    messagesFile = path.join(tempDir, "messages.json");
    const fileRepository = new FileRepository(pino({level: "silent"}));
    mappingStore = new JidMappingStore({
      accountId: "acct1",
      jidMappingsFile,
      fileRepository,
      logger: pino({level: "silent"}),
      storeWriteMs: 5
    });
    await mappingStore.load();
    store = new MessageStore({
      accountId: "acct1",
      messagesFile,
      fileRepository,
      jidMappingStore: mappingStore,
      logger: pino({level: "silent"}),
      storeWriteMs: 5
    });
    await store.load();
  });

  afterEach(async () => {
    await mappingStore.flush();
    mappingStore.dispose();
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

  it("canonicalizes direct-message chat JID from remoteJidAlt when remoteJid is LID", async () => {
    const result = await store.upsertRawMessages(
      [
        rawMessage({
          key: {
            id: "m-lid-alt",
            remoteJid: "abc123@lid",
            remoteJidAlt: "15551234567@s.whatsapp.net",
            fromMe: false
          },
          pushName: "Alice",
          messageTimestamp: 1700000100
        })
      ],
      "messages_upsert"
    );

    expect(result.latestActivities[0].jid).toBe("15551234567@s.whatsapp.net");

    const conversation = store.listConversation("15551234567@s.whatsapp.net", {limit: 10});
    expect(conversation.chatJid).toBe("15551234567@s.whatsapp.net");
    expect(conversation.items[0].chatJid).toBe("15551234567@s.whatsapp.net");
  });

  it("canonicalizes group participant senderJid from participantAlt while preserving group chat JID", async () => {
    await store.upsertRawMessages(
      [
        rawMessage({
          key: {
            id: "m-group-1",
            remoteJid: "120363012345678901@g.us",
            participant: "sender123@lid",
            participantAlt: "15557654321@s.whatsapp.net",
            fromMe: false
          },
          pushName: "Participant",
          messageTimestamp: 1700000101
        })
      ],
      "messages_upsert"
    );

    const conversation = store.listConversation("120363012345678901@g.us", {limit: 10});
    expect(conversation.items[0].chatJid).toBe("120363012345678901@g.us");
    expect(conversation.items[0].senderJid).toBe("15557654321@s.whatsapp.net");
  });

  it("uses lookupPnForLid when alt fields are missing", async () => {
    const result = await store.upsertRawMessages(
      [
        rawMessage({
          key: {id: "m-cache-hit", remoteJid: "lookup123@lid", fromMe: false},
          messageTimestamp: 1700000102
        })
      ],
      "messages_upsert",
      {
        lookupPnForLid: async (lid) => lid === "lookup123@lid" ? "15550001111@s.whatsapp.net" : null
      }
    );

    expect(result.latestActivities[0].jid).toBe("15550001111@s.whatsapp.net");
    expect(mappingStore.getPnForLid("lookup123@lid")).toBe("15550001111@s.whatsapp.net");
  });

  it("keeps LID when alt fields are missing and lookupPnForLid misses", async () => {
    const result = await store.upsertRawMessages(
      [
        rawMessage({
          key: {id: "m-cache-miss", remoteJid: "lookup-miss@lid", fromMe: false},
          messageTimestamp: 1700000103
        })
      ],
      "messages_upsert",
      {
        lookupPnForLid: async () => null
      }
    );

    expect(result.latestActivities[0].jid).toBe("lookup-miss@lid");
  });

  it("prefers alt-field mapping over a stale cached mapping", async () => {
    mappingStore.rememberPair("stale123@lid", "10000000000@s.whatsapp.net", "lid_mapping_event");

    const result = await store.upsertRawMessages(
      [
        rawMessage({
          key: {
            id: "m-stale-override",
            remoteJid: "stale123@lid",
            remoteJidAlt: "19999999999@s.whatsapp.net",
            fromMe: false
          },
          messageTimestamp: 1700000104
        })
      ],
      "messages_upsert"
    );

    expect(result.latestActivities[0].jid).toBe("19999999999@s.whatsapp.net");
    expect(mappingStore.getPnForLid("stale123@lid")).toBe("19999999999@s.whatsapp.net");
  });

  it("reads a legacy LID conversation via the PN endpoint after a mapping is learned", async () => {
    await store.upsertRawMessages(
      [
        rawMessage({
          key: {id: "m-legacy", remoteJid: "legacy123@lid", fromMe: false},
          messageTimestamp: 1700000105,
          message: {conversation: "legacy-lid"}
        })
      ],
      "messages_upsert"
    );

    mappingStore.rememberPair("legacy123@lid", "18887776666@s.whatsapp.net", "lid_mapping_event");

    await store.upsertRawMessages(
      [
        rawMessage({
          key: {id: "m-pn", remoteJid: "18887776666@s.whatsapp.net", fromMe: false},
          messageTimestamp: 1700000106,
          message: {conversation: "pn-msg"}
        })
      ],
      "messages_upsert"
    );

    const conversation = store.listConversation("18887776666@s.whatsapp.net", {limit: 10});
    expect(conversation.chatJid).toBe("18887776666@s.whatsapp.net");
    expect(conversation.items.map((item) => item.messageId)).toEqual(["m-legacy", "m-pn"]);
    expect(conversation.items.every((item) => item.chatJid === "18887776666@s.whatsapp.net")).toBe(true);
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
