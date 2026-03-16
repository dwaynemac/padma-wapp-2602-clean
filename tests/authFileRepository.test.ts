import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pino from "pino";
import {AuthFileRepository} from "../src/services/authFileRepository.js";

describe("AuthFileRepository", () => {
  let tempDir: string;
  let repository: AuthFileRepository;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "wapp-auth-file-repo-"));
    repository = new AuthFileRepository(pino({level: "silent"}));
  });

  afterEach(async () => {
    await fs.rm(tempDir, {recursive: true, force: true});
  });

  it("creates auth directories for an account", async () => {
    const paths = await repository.ensureAuthDirectory(tempDir, "acct1");

    await expect(fs.stat(paths.baseDir)).resolves.toBeTruthy();
    await expect(fs.stat(paths.authDir)).resolves.toBeTruthy();
  });

  it("lists account ids from auth directories", async () => {
    await repository.ensureAuthDirectory(tempDir, "a1");
    await repository.ensureAuthDirectory(tempDir, "b2");

    const ids = await repository.listAccountIds(tempDir);
    expect(ids).toEqual(["a1", "b2"]);
  });
});
