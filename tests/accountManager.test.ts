import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pino from "pino";
import type {AppConfig} from "../src/config.js";
import {AccountManager} from "../src/services/accountManager.js";
import {AuthFileRepository} from "../src/services/authFileRepository.js";
import {SqliteRepository} from "../src/services/sqliteRepository.js";

describe("AccountManager auth directory behavior", () => {
  let tempDir: string;
  let authFileRepository: AuthFileRepository;
  let sqliteRepository: SqliteRepository;
  let manager: AccountManager;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "wapp-account-manager-"));
    authFileRepository = new AuthFileRepository(pino({level: "silent"}));
    sqliteRepository = new SqliteRepository(path.join(tempDir, "app.sqlite"), pino({level: "silent"}));
    manager = new AccountManager(testConfig(tempDir), pino({level: "silent"}), authFileRepository, sqliteRepository);
  });

  afterEach(async () => {
    await manager.shutdown();
    await fs.rm(tempDir, {recursive: true, force: true});
  });

  it("keeps auth-only accounts visible even without a SQLite row", async () => {
    const accountId = "auth-only";
    await authFileRepository.ensureAuthDirectory(tempDir, accountId);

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

  it("ignores stray legacy JSON files when no SQLite row exists", async () => {
    const accountId = "ignore-legacy-json";
    const paths = await authFileRepository.ensureAuthDirectory(tempDir, accountId);
    await fs.writeFile(path.join(paths.baseDir, "contacts.json"), JSON.stringify({
      items: [{jid: "15550001111@s.whatsapp.net"}]
    }));
    await fs.writeFile(path.join(paths.baseDir, "state.json"), JSON.stringify({
      accountId,
      contactCount: 99
    }));

    await manager.initialize();

    expect(await sqliteRepository.hasAccount(accountId)).toBe(false);

    const summaries = await manager.listAccounts();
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
    appsignalActive: false,
    appsignalPushApiKey: null,
    appsignalAppName: null,
    appsignalAppEnv: "test",
    appsignalHostname: null,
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
