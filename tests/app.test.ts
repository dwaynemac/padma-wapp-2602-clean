import {jest} from "@jest/globals";
import pino from "pino";
import request from "supertest";
import {createApp} from "../src/app.js";
import type {AppConfig} from "../src/config.js";
import {AppError} from "../src/errors.js";
import type {AccountManagerPort} from "../src/services/accountManager.js";
import type {
  AccountStatus,
  ContactCheckResult,
  ContactAvatarQuality,
  ContactAvatarResult,
  ContactListResult,
  ContactRecord,
  ConversationMessageRecord,
  ContactWithTagsResult,
  ConversationResult,
  SendTextMessageInput
} from "../src/types/domain.js";
import type {SyncTriggerResult} from "../src/services/baileysSession.js";
import {describeIfSocketTestsEnabled} from "./apiHelpers.js";

function sampleStatus(): AccountStatus {
  const now = new Date().toISOString();
  return {
    accountId: "acct1",
    createdAt: now,
    connectionState: "idle",
    isConnected: false,
    qr: null,
    qrDataUrl: null,
    qrUpdatedAt: null,
    lastConnectedAt: null,
    lastDisconnectedAt: null,
    lastError: null,
    contactCount: 0,
    sync: {
      syncRunId: null,
      status: "idle",
      startedAt: null,
      completedAt: null,
      durationMs: null,
      contactsWritten: 0,
      eventsObserved: 0,
      error: null
    },
    updatedAt: now
  };
}

function sampleContact(): ContactRecord {
  return {
    accountId: "acct1",
    jid: "123@s.whatsapp.net",
    phoneNumber: "123",
    displayName: "Alice",
    notify: "Alice",
    verifiedName: null,
    isBusiness: false,
    isGroup: false,
    isMe: false,
    lastActivityAt: null,
    lastMessagePreview: null,
    lastMessageType: null,
    lastMessageFromMe: null,
    updatedAt: new Date().toISOString(),
    source: "contacts_upsert"
  };
}

function sampleContactList(): ContactListResult {
  return {
    items: [sampleContact()],
    page: {nextCursor: null, limit: 50, total: 1}
  };
}

function sampleContactWithTags(): ContactWithTagsResult {
  return {
    item: sampleContact(),
    tags: [
      {
        id: "12",
        name: "VIP",
        colorHex: "#25D366",
        predefinedId: "1"
      }
    ]
  };
}

function sampleSyncResult(): SyncTriggerResult {
  return {
    httpStatus: 200,
    sync: sampleStatus().sync,
    account: sampleStatus()
  };
}

function sampleConversation(): ConversationResult {
  return {
    chatJid: "123@s.whatsapp.net",
    items: [
      {
        accountId: "acct1",
        chatJid: "123@s.whatsapp.net",
        messageId: "m1",
        senderJid: "123@s.whatsapp.net",
        fromMe: false,
        timestamp: new Date().toISOString(),
        text: "hello",
        messageType: "conversation",
        source: "messages_upsert"
      }
    ],
    page: {
      limit: 50,
      total: 1,
      hasMore: false
    }
  };
}

function sampleContactAvatar(
  quality: ContactAvatarQuality = "low",
  avatarUrl: string | null = "https://mmg.whatsapp.net/avatar.jpg"
): ContactAvatarResult {
  return {
    jid: "123@s.whatsapp.net",
    quality,
    avatarUrl,
    fetchedAt: new Date().toISOString()
  };
}

function sampleContactCheck(exists = true, jid = "123@s.whatsapp.net"): ContactCheckResult {
  return {
    exists,
    jid: exists ? jid : null
  };
}

function sampleSentMessage(): ConversationMessageRecord {
  return {
    accountId: "acct1",
    chatJid: "123@s.whatsapp.net",
    messageId: "m-send-1",
    senderJid: null,
    fromMe: true,
    timestamp: new Date().toISOString(),
    text: "hola",
    messageType: "conversation",
    source: "api_send"
  };
}

function testConfig(): AppConfig {
  return {
    nodeEnv: "test",
    port: 3333,
    apiKey: "secret",
    corsOrigin: "*",
    dataDir: "/tmp/test",
    storeWriteMs: 10_000,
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

function fakeManager(): jest.Mocked<AccountManagerPort> {
  const status = sampleStatus();
  return {
    initialize: jest.fn(async () => undefined),
    listAccounts: jest.fn(async () => []),
    ensureAccount: jest.fn(async () => status),
    getStatus: jest.fn(async () => status),
    connect: jest.fn(async () => status),
    disconnect: jest.fn(async () => status),
    logout: jest.fn(async () => status),
    clearData: jest.fn(async () => status),
    syncContacts: jest.fn(async () => sampleSyncResult()),
    listContacts: jest.fn(async () => sampleContactList()),
    getContact: jest.fn(async () => sampleContact()),
    getContactWithTags: jest.fn(async () => sampleContactWithTags()),
    checkContactOnWhatsApp: jest.fn(async () => sampleContactCheck()),
    getContactAvatar: jest.fn(async () => sampleContactAvatar()),
    getConversation: jest.fn(async () => sampleConversation()),
    sendTextMessage: jest.fn(async () => sampleSentMessage()),
    shutdown: jest.fn(async () => undefined)
  } as unknown as jest.Mocked<AccountManagerPort>;
}

describe("account routes", () => {
  it.each([
    ["get", "/accounts", "listAccounts"],
    ["put", "/accounts/acct1", "ensureAccount"],
    ["get", "/accounts/acct1/status", "getStatus"],
    ["post", "/accounts/acct1/connect", "connect"],
    ["post", "/accounts/acct1/disconnect", "disconnect"],
    ["post", "/accounts/acct1/logout", "logout"],
    ["post", "/accounts/acct1/clear_data", "clearData"],
    ["post", "/accounts/acct1/sync", "syncContacts"],
    ["get", "/accounts/acct1/contacts", "listContacts"],
    ["get", "/accounts/acct1/contacts/123", "getContactWithTags"],
    ["get", "/accounts/acct1/contacts/123/check", "checkContactOnWhatsApp"],
    ["get", "/accounts/acct1/contacts/123/avatar", "getContactAvatar"],
    ["get", "/accounts/acct1/contacts/123/conversation", "getConversation"],
    ["post", "/accounts/acct1/contacts/123/messages", "sendTextMessage"]
  ] as const)("forwards failures from %s %s", async (method, path, operation) => {
    const manager = fakeManager();
    const app = createApp({config: testConfig(), logger: pino({level: "silent"}), accountManager: manager});
    const error = new AppError(503, "NOT_CONNECTED", "Account unavailable");

    // Both immediate throws and rejected promises must reach the same error middleware.
    manager[operation].mockImplementationOnce(() => { throw error; });
    manager[operation].mockRejectedValueOnce(error);

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const response = await request(app)[method](path)
        .set({"x-api-key": "secret"})
        .send({text: "Hello"});
      expect(response.status).toBe(503);
      expect(response.body.error).toEqual({code: "NOT_CONNECTED", message: "Account unavailable"});
    }
    expect(manager[operation]).toHaveBeenCalledTimes(2);
  });

  it("clears cached account data through the account route", async () => {
    const manager = fakeManager();
    const app = createApp({config: testConfig(), logger: pino({level: "silent"}), accountManager: manager});

    const res = await request(app)
      .post("/accounts/acct1/clear_data")
      .set({"x-api-key": "secret"});

    expect(res.status).toBe(200);
    expect(res.body.account.accountId).toBe("acct1");
    expect(manager.clearData).toHaveBeenCalledWith("acct1");
  });
});

describeIfSocketTestsEnabled("API app (Supertest)", () => {
  it("serves health without API key", async () => {
    const manager = fakeManager();
    const app = createApp({config: testConfig(), logger: pino({level: "silent"}), accountManager: manager});
    const res = await request(app).get("/health");
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
  });

  it("rejects protected routes without API key", async () => {
    const manager = fakeManager();
    const app = createApp({config: testConfig(), logger: pino({level: "silent"}), accountManager: manager});
    const res = await request(app).get("/accounts");
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("UNAUTHORIZED");
  });

  it("supports account and contact endpoints with API key", async () => {
    const manager = fakeManager();
    manager.getContactAvatar.mockResolvedValue(sampleContactAvatar("high"));
    const app = createApp({config: testConfig(), logger: pino({level: "silent"}), accountManager: manager});

    const headers = {"x-api-key": "secret"};
    const ensureRes = await request(app).put("/accounts/acct1").set(headers);
    expect(ensureRes.status).toBe(200);
    expect(manager.ensureAccount).toHaveBeenCalledWith("acct1");

    const statusRes = await request(app).get("/accounts/acct1/status").set(headers);
    expect(statusRes.status).toBe(200);
    expect(statusRes.headers["x-request-id"]).toBeTruthy();

    const syncRes = await request(app).post("/accounts/acct1/sync").set(headers);
    expect(syncRes.status).toBe(200);
    expect(manager.syncContacts).toHaveBeenCalledWith("acct1");

    const listRes = await request(app).get("/accounts/acct1/contacts?q=alice&limit=50").set(headers);
    expect(listRes.status).toBe(200);
    expect(listRes.body.items).toHaveLength(1);

    const oneRes = await request(app).get("/accounts/acct1/contacts/123%40s.whatsapp.net").set(headers);
    expect(oneRes.status).toBe(200);
    expect(oneRes.body.item.jid).toBe("123@s.whatsapp.net");
    expect(oneRes.body.tags).toHaveLength(1);
    expect(oneRes.body.tags[0].colorHex).toBe("#25D366");
    expect(oneRes.body.tags[0].color).toBeUndefined();
    expect(manager.getContactWithTags).toHaveBeenCalledWith("acct1", "123@s.whatsapp.net");

    const checkRes = await request(app).get("/accounts/acct1/contacts/123%40s.whatsapp.net/check").set(headers);
    expect(checkRes.status).toBe(200);
    expect(checkRes.body).toEqual({
      exists: true,
      jid: "123@s.whatsapp.net"
    });
    expect(manager.checkContactOnWhatsApp).toHaveBeenCalledWith("acct1", "123@s.whatsapp.net");

    const avatarRes = await request(app)
      .get("/accounts/acct1/contacts/123%40s.whatsapp.net/avatar?quality=high")
      .set(headers);
    expect(avatarRes.status).toBe(200);
    expect(avatarRes.body.jid).toBe("123@s.whatsapp.net");
    expect(avatarRes.body.quality).toBe("high");
    expect(manager.getContactAvatar).toHaveBeenCalledWith("acct1", "123@s.whatsapp.net", "high");

    const convoRes = await request(app)
      .get("/accounts/acct1/contacts/123%40s.whatsapp.net/conversation?limit=20")
      .set(headers);
    expect(convoRes.status).toBe(200);
    expect(convoRes.body.chatJid).toBe("123@s.whatsapp.net");
  });

  it("defaults avatar quality to low and allows null avatar URLs", async () => {
    const manager = fakeManager();
    manager.getContactAvatar.mockResolvedValue(sampleContactAvatar("low", null));
    const app = createApp({config: testConfig(), logger: pino({level: "silent"}), accountManager: manager});

    const res = await request(app)
      .get("/accounts/acct1/contacts/123%40s.whatsapp.net/avatar")
      .set({"x-api-key": "secret"});

    expect(res.status).toBe(200);
    expect(res.body.quality).toBe("low");
    expect(res.body.avatarUrl).toBeNull();
    expect(manager.getContactAvatar).toHaveBeenCalledWith("acct1", "123@s.whatsapp.net", "low");
  });

  it("validates avatar quality query param", async () => {
    const manager = fakeManager();
    const app = createApp({config: testConfig(), logger: pino({level: "silent"}), accountManager: manager});

    const res = await request(app)
      .get("/accounts/acct1/contacts/123%40s.whatsapp.net/avatar?quality=full")
      .set({"x-api-key": "secret"});

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("BAD_REQUEST");
    expect(manager.getContactAvatar).not.toHaveBeenCalled();
  });

  it("returns not connected from avatar endpoint", async () => {
    const manager = fakeManager();
    manager.getContactAvatar.mockRejectedValue(new AppError(409, "NOT_CONNECTED", "Account is not connected"));
    const app = createApp({config: testConfig(), logger: pino({level: "silent"}), accountManager: manager});

    const res = await request(app)
      .get("/accounts/acct1/contacts/123%40s.whatsapp.net/avatar")
      .set({"x-api-key": "secret"});

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("NOT_CONNECTED");
  });

  it("returns contact not found from avatar endpoint", async () => {
    const manager = fakeManager();
    manager.getContactAvatar.mockRejectedValue(new AppError(404, "BAD_REQUEST", "Contact not found"));
    const app = createApp({config: testConfig(), logger: pino({level: "silent"}), accountManager: manager});

    const res = await request(app)
      .get("/accounts/acct1/contacts/missing%40s.whatsapp.net/avatar")
      .set({"x-api-key": "secret"});

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("BAD_REQUEST");
  });

  it("sends a text message to the selected contact route", async () => {
    const manager = fakeManager();
    const app = createApp({config: testConfig(), logger: pino({level: "silent"}), accountManager: manager});

    const body: SendTextMessageInput = {text: "hola"};
    const res = await request(app)
      .post("/accounts/acct1/contacts/123%40s.whatsapp.net/messages")
      .set({"x-api-key": "secret"})
      .send(body);

    expect(res.status).toBe(201);
    expect(res.body.message.messageId).toBe("m-send-1");
    expect(manager.sendTextMessage).toHaveBeenCalledWith("acct1", "123@s.whatsapp.net", {text: "hola"});
  });

  it("validates send message request body", async () => {
    const manager = fakeManager();
    const app = createApp({config: testConfig(), logger: pino({level: "silent"}), accountManager: manager});

    const res = await request(app)
      .post("/accounts/acct1/contacts/123%40s.whatsapp.net/messages")
      .set({"x-api-key": "secret"})
      .send({text: "   "});

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("BAD_REQUEST");
    expect(manager.sendTextMessage).not.toHaveBeenCalled();
  });

  it("returns not connected from send message endpoint", async () => {
    const manager = fakeManager();
    manager.sendTextMessage.mockRejectedValue(new AppError(409, "NOT_CONNECTED", "Account is not connected"));
    const app = createApp({config: testConfig(), logger: pino({level: "silent"}), accountManager: manager});

    const res = await request(app)
      .post("/accounts/acct1/contacts/123%40s.whatsapp.net/messages")
      .set({"x-api-key": "secret"})
      .send({text: "hola"});

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe("NOT_CONNECTED");
  });
});
