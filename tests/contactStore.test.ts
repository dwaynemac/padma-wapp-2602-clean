import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pino from "pino";
import {normalizeContact, ContactStore} from "../src/services/contactStore.js";
import {FileRepository} from "../src/services/fileRepository.js";

describe("ContactStore", () => {
  let tempDir: string;
  let contactsFile: string;
  let store: ContactStore;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "wapp-contact-store-"));
    contactsFile = path.join(tempDir, "contacts.json");
    const fileRepository = new FileRepository(pino({level: "silent"}));
    store = new ContactStore({
      accountId: "acct1",
      contactsFile,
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

  it("normalizes a contact", () => {
    const record = normalizeContact("acct1", {id: "12345@s.whatsapp.net", notify: "Alice"}, "contacts_upsert");
    expect(record).not.toBeNull();
    expect(record?.jid).toBe("12345@s.whatsapp.net");
    expect(record?.phoneNumber).toBe("12345");
    expect(record?.displayName).toBe("Alice");
  });

  it("upserts and lists contacts with search", async () => {
    await store.upsertRawContacts(
      [
        {id: "12345@s.whatsapp.net", notify: "Alice"},
        {id: "67890@s.whatsapp.net", notify: "Bob"}
      ],
      "contacts_upsert"
    );
    await store.flush();

    const page = store.list({limit: 50, q: "ali"});
    expect(page.items).toHaveLength(1);
    expect(page.items[0].notify).toBe("Alice");
  });

  it("merges updates without clearing prior name", async () => {
    await store.upsertRawContacts([{id: "12345@s.whatsapp.net", notify: "Alice"}], "contacts_upsert");
    await store.upsertRawContacts([{id: "12345@s.whatsapp.net"}], "contacts_update");
    const contact = store.get("12345@s.whatsapp.net");
    expect(contact?.notify).toBe("Alice");
  });

  it("orders contacts by latest activity first", async () => {
    await store.upsertRawContacts(
      [
        {id: "11111@s.whatsapp.net", notify: "Older"},
        {id: "22222@s.whatsapp.net", notify: "Newer"}
      ],
      "contacts_upsert"
    );

    store.applyMessageActivities([
      {
        jid: "11111@s.whatsapp.net",
        lastActivityAt: "2026-02-26T10:00:00.000Z",
        lastMessagePreview: "old",
        lastMessageType: "conversation",
        lastMessageFromMe: false
      },
      {
        jid: "22222@s.whatsapp.net",
        lastActivityAt: "2026-02-26T11:00:00.000Z",
        lastMessagePreview: "new",
        lastMessageType: "conversation",
        lastMessageFromMe: false
      }
    ]);

    const page = store.list({limit: 50});
    expect(page.items.map((item) => item.jid)).toEqual([
      "22222@s.whatsapp.net",
      "11111@s.whatsapp.net"
    ]);
  });

  it("backfills displayName from message activity when contact has no name fields", async () => {
    await store.upsertRawContacts([{id: "33333@s.whatsapp.net"}], "contacts_upsert");
    const before = store.get("33333@s.whatsapp.net");

    expect(before).not.toBeNull();
    expect(before?.displayName).toBeNull();
    expect(before?.notify).toBeNull();
    expect(before?.verifiedName).toBeNull();

    await new Promise((resolve) => setTimeout(resolve, 5));

    store.applyMessageActivities([
      {
        jid: "33333@s.whatsapp.net",
        lastActivityAt: "2026-02-26T12:00:00.000Z",
        lastMessagePreview: "hello",
        lastMessageType: "conversation",
        lastMessageFromMe: false,
        bestEffortDisplayName: "Alice Push"
      }
    ]);
    await store.flush();

    const after = store.get("33333@s.whatsapp.net");
    expect(after?.displayName).toBe("Alice Push");
    expect(after?.notify).toBeNull();
    expect(after?.verifiedName).toBeNull();
    expect(after?.updatedAt).not.toBe(before?.updatedAt);
  });

  it("does not overwrite notify/displayName with best-effort backfill", async () => {
    await store.upsertRawContacts([{id: "44444@s.whatsapp.net", notify: "Real Name"}], "contacts_upsert");
    const before = store.get("44444@s.whatsapp.net");

    expect(before?.displayName).toBe("Real Name");
    expect(before?.notify).toBe("Real Name");

    await new Promise((resolve) => setTimeout(resolve, 5));

    store.applyMessageActivities([
      {
        jid: "44444@s.whatsapp.net",
        lastActivityAt: "2026-02-26T12:05:00.000Z",
        lastMessagePreview: "new msg",
        lastMessageType: "conversation",
        lastMessageFromMe: false,
        bestEffortDisplayName: "Wrong Name"
      }
    ]);
    await store.flush();

    const after = store.get("44444@s.whatsapp.net");
    expect(after?.displayName).toBe("Real Name");
    expect(after?.notify).toBe("Real Name");
    expect(after?.updatedAt).toBe(before?.updatedAt);
  });

  it("does not overwrite an existing displayName when notify is missing", async () => {
    await store.upsertRawContacts([{id: "55555@s.whatsapp.net", name: "Profile Name"}], "contacts_upsert");
    const before = store.get("55555@s.whatsapp.net");

    expect(before?.displayName).toBe("Profile Name");
    expect(before?.notify).toBeNull();

    await new Promise((resolve) => setTimeout(resolve, 5));

    store.applyMessageActivities([
      {
        jid: "55555@s.whatsapp.net",
        lastActivityAt: "2026-02-26T12:07:00.000Z",
        lastMessagePreview: "new msg",
        lastMessageType: "conversation",
        lastMessageFromMe: false,
        bestEffortDisplayName: "Wrong Push Name"
      }
    ]);
    await store.flush();

    const after = store.get("55555@s.whatsapp.net");
    expect(after?.displayName).toBe("Profile Name");
    expect(after?.notify).toBeNull();
    expect(after?.updatedAt).toBe(before?.updatedAt);
  });

  it("does not backfill group contact names from message activity", async () => {
    await store.upsertRawContacts([{id: "12345-67890@g.us"}], "contacts_upsert");
    const before = store.get("12345-67890@g.us");

    expect(before?.isGroup).toBe(true);
    expect(before?.displayName).toBeNull();

    await new Promise((resolve) => setTimeout(resolve, 5));

    store.applyMessageActivities([
      {
        jid: "12345-67890@g.us",
        lastActivityAt: "2026-02-26T12:10:00.000Z",
        lastMessagePreview: "group msg",
        lastMessageType: "conversation",
        lastMessageFromMe: false,
        bestEffortDisplayName: "Participant Name"
      }
    ]);
    await store.flush();

    const after = store.get("12345-67890@g.us");
    expect(after?.displayName).toBeNull();
    expect(after?.updatedAt).toBe(before?.updatedAt);
  });
});
