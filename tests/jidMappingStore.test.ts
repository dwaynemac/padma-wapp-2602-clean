import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pino from "pino";
import {FileRepository} from "../src/services/fileRepository.js";
import {JidMappingStore} from "../src/services/jidMappingStore.js";

describe("JidMappingStore", () => {
  let tempDir: string;
  let jidMappingsFile: string;
  let fileRepository: FileRepository;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "wapp-jid-mapping-store-"));
    jidMappingsFile = path.join(tempDir, "jid-mappings.json");
    fileRepository = new FileRepository(pino({level: "silent"}));
  });

  afterEach(async () => {
    await fs.rm(tempDir, {recursive: true, force: true});
  });

  it("stores and reloads mappings from disk", async () => {
    const store = new JidMappingStore({
      accountId: "acct1",
      jidMappingsFile,
      fileRepository,
      logger: pino({level: "silent"}),
      storeWriteMs: 5
    });
    await store.load();

    expect(store.rememberPair("abc123@lid", "15551234567@s.whatsapp.net", "lid_mapping_event")).toBe(true);
    await store.flush();
    store.dispose();

    const reloaded = new JidMappingStore({
      accountId: "acct1",
      jidMappingsFile,
      fileRepository,
      logger: pino({level: "silent"}),
      storeWriteMs: 5
    });
    await reloaded.load();

    expect(reloaded.getPnForLid("abc123@lid")).toBe("15551234567@s.whatsapp.net");
    expect(reloaded.getLidsForPn("15551234567@s.whatsapp.net")).toEqual(["abc123@lid"]);
    reloaded.dispose();
  });

  it("normalizes bare digit phone numbers to PN jids", async () => {
    const store = new JidMappingStore({
      accountId: "acct1",
      jidMappingsFile,
      fileRepository,
      logger: pino({level: "silent"}),
      storeWriteMs: 5
    });
    await store.load();

    store.rememberPair("digits1@lid", "15550000000", "contact_phone_number");
    expect(store.getPnForLid("digits1@lid")).toBe("15550000000@s.whatsapp.net");
    store.dispose();
  });

  it("ignores invalid pairs", async () => {
    const store = new JidMappingStore({
      accountId: "acct1",
      jidMappingsFile,
      fileRepository,
      logger: pino({level: "silent"}),
      storeWriteMs: 5
    });
    await store.load();

    expect(store.rememberPair("not-a-lid@s.whatsapp.net", "15550000000", "lid_mapping_event")).toBe(false);
    expect(store.rememberPair("abc@lid", "not-a-phone", "lid_mapping_event")).toBe(false);
    expect(store.getPnForLid("abc@lid")).toBeNull();
    store.dispose();
  });

  it("returns inverse aliases for a PN", async () => {
    const store = new JidMappingStore({
      accountId: "acct1",
      jidMappingsFile,
      fileRepository,
      logger: pino({level: "silent"}),
      storeWriteMs: 5
    });
    await store.load();

    store.rememberPair("b@lid", "15551112222@s.whatsapp.net", "lid_mapping_event");
    store.rememberPair("a@lid", "15551112222@s.whatsapp.net", "lid_mapping_event");

    expect(store.getLidsForPn("15551112222")).toEqual(["a@lid", "b@lid"]);
    store.dispose();
  });
});

