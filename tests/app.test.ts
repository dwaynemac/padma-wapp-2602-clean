import {jest} from "@jest/globals";
import pino from "pino";
import request from "supertest";
import {createApp} from "../src/app.js";
import type {AppConfig} from "../src/config.js";
import {AppError} from "../src/errors.js";
import type {AccountManagerPort} from "../src/services/accountManager.js";
import type {
  AccountStatus,
  ContactAvatarQuality,
  ContactAvatarResult,
  ContactListResult,
  ContactRecord,
  ContactWithTagsResult,
  ConversationResult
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

function testConfig(): AppConfig {
  return {
    nodeEnv: "test",
    port: 3333,
    apiKey: "secret",
    corsOrigin: "*",
    appsignalActive: false,
    appsignalPushApiKey: null,
    appsignalAppName: null,
    appsignalAppEnv: "test",
    appsignalHostname: null,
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

type AsyncMethod = (...args: any[]) => Promise<any>;

function mockAsyncMethod<T extends AsyncMethod>(value: Awaited<ReturnType<T>>): jest.MockedFunction<T> {
  return jest.fn((..._args: Parameters<T>) => Promise.resolve(value) as ReturnType<T>) as unknown as jest.MockedFunction<T>;
}

function fakeManager(): jest.Mocked<AccountManagerPort> {
  const status = sampleStatus();
  return {
    initialize: mockAsyncMethod<AccountManagerPort["initialize"]>(undefined),
    listAccounts: mockAsyncMethod<AccountManagerPort["listAccounts"]>([]),
    ensureAccount: mockAsyncMethod<AccountManagerPort["ensureAccount"]>(status),
    getStatus: mockAsyncMethod<AccountManagerPort["getStatus"]>(status),
    connect: mockAsyncMethod<AccountManagerPort["connect"]>(status),
    disconnect: mockAsyncMethod<AccountManagerPort["disconnect"]>(status),
    logout: mockAsyncMethod<AccountManagerPort["logout"]>(status),
    syncContacts: mockAsyncMethod<AccountManagerPort["syncContacts"]>(sampleSyncResult()),
    listContacts: mockAsyncMethod<AccountManagerPort["listContacts"]>(sampleContactList()),
    getContact: mockAsyncMethod<AccountManagerPort["getContact"]>(sampleContact()),
    getContactWithTags: mockAsyncMethod<AccountManagerPort["getContactWithTags"]>(sampleContactWithTags()),
    getContactAvatar: jest.fn(
      (_accountId: string, _jid: string, quality: ContactAvatarQuality) => Promise.resolve(sampleContactAvatar(quality))
    ) as unknown as jest.MockedFunction<AccountManagerPort["getContactAvatar"]>,
    getConversation: mockAsyncMethod<AccountManagerPort["getConversation"]>(sampleConversation()),
    shutdown: mockAsyncMethod<AccountManagerPort["shutdown"]>(undefined)
  };
}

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

  it("returns the existing JSON error envelope for unexpected 500 errors", async () => {
    const manager = fakeManager();
    manager.listAccounts.mockRejectedValue(new Error("boom"));
    const app = createApp({config: testConfig(), logger: pino({level: "silent"}), accountManager: manager});

    const res = await request(app)
      .get("/accounts")
      .set({"x-api-key": "secret"});

    expect(res.status).toBe(500);
    expect(res.body).toEqual({
      error: {
        code: "INTERNAL_ERROR",
        message: "Unexpected server error"
      }
    });
  });
});
