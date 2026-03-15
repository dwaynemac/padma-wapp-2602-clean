import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pino from "pino";
import {LabelStore} from "../src/services/labelStore.js";
import {SqliteRepository} from "../src/services/sqliteRepository.js";

describe("LabelStore", () => {
  let tempDir: string;
  let sqliteRepository: SqliteRepository;
  let store: LabelStore;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "wapp-label-store-"));
    sqliteRepository = new SqliteRepository(path.join(tempDir, "app.sqlite"), pino({level: "silent"}));
    await sqliteRepository.initialize();
    store = new LabelStore({
      accountId: "acct1",
      sqliteRepository,
      logger: pino({level: "silent"}),
      storeWriteMs: 5
    });
    await store.load();
  });

  afterEach(async () => {
    await store.flush();
    store.dispose();
    sqliteRepository.close();
    await fs.rm(tempDir, {recursive: true, force: true});
  });

  it("maps label color IDs to colorHex", () => {
    store.applyLabelEdit({id: "label-1", name: "VIP", color: 3, predefinedId: 1, deleted: false});
    store.applyAssociationEvent({
      type: "add",
      association: {
        type: "label_jid",
        chatId: "123@s.whatsapp.net",
        labelId: "label-1"
      }
    });

    const tags = store.listTagsForChatJids(["123@s.whatsapp.net"]);
    expect(tags).toEqual([
      {
        id: "label-1",
        name: "VIP",
        colorHex: "#25D366",
        predefinedId: "1"
      }
    ]);
  });

  it("adds and removes chat label associations", () => {
    store.applyLabelEdit({id: "label-2", name: "Lead", color: 2, deleted: false});
    store.applyChatAssociationAdd("123@s.whatsapp.net", "label-2");
    expect(store.listTagsForChatJids(["123@s.whatsapp.net"]).map((tag) => tag.id)).toEqual(["label-2"]);

    store.applyChatAssociationRemove("123@s.whatsapp.net", "label-2");
    expect(store.listTagsForChatJids(["123@s.whatsapp.net"])).toEqual([]);
  });

  it("ignores message label associations", () => {
    store.applyLabelEdit({id: "label-3", name: "Ignore", color: 1, deleted: false});

    const changed = store.applyAssociationEvent({
      type: "add",
      association: {
        type: "label_message",
        chatId: "123@s.whatsapp.net",
        messageId: "m1",
        labelId: "label-3"
      }
    });

    expect(changed).toBe(false);
    expect(store.listTagsForChatJids(["123@s.whatsapp.net"])).toEqual([]);
  });

  it("returns null colorHex for unknown color IDs", () => {
    store.applyLabelEdit({id: "label-4", name: "Unknown", color: 999, deleted: false});
    store.applyChatAssociationAdd("123@s.whatsapp.net", "label-4");

    const tags = store.listTagsForChatJids(["123@s.whatsapp.net"]);
    expect(tags).toHaveLength(1);
    expect(tags[0].colorHex).toBeNull();
  });

  it("persists labels and associations to disk", async () => {
    store.applyLabelEdit({id: "label-5", name: "Persisted", color: 0, deleted: false});
    store.applyChatAssociationAdd("123@s.whatsapp.net", "label-5");
    await store.flush();
    store.dispose();

    const reloaded = new LabelStore({
      accountId: "acct1",
      sqliteRepository,
      logger: pino({level: "silent"}),
      storeWriteMs: 5
    });
    await reloaded.load();

    expect(reloaded.listTagsForChatJids(["123@s.whatsapp.net"])).toEqual([
      {
        id: "label-5",
        name: "Persisted",
        colorHex: "#E6007A"
      }
    ]);

    await reloaded.flush();
    reloaded.dispose();
  });
});
