import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pino from "pino";
import {FileRepository} from "../src/services/fileRepository.js";

describe("FileRepository", () => {
  let tempDir: string;
  let repository: FileRepository;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "wapp-file-repo-"));
    repository = new FileRepository(pino({level: "silent"}));
  });

  afterEach(async () => {
    await fs.rm(tempDir, {recursive: true, force: true});
  });

  it("reads fallback for missing json files", async () => {
    const result = await repository.readJson(path.join(tempDir, "missing.json"), {ok: true});
    expect(result).toEqual({ok: true});
  });

  it("writes and reads json atomically", async () => {
    const filePath = path.join(tempDir, "data.json");
    await repository.writeJsonAtomic(filePath, {name: "test", count: 2});
    const result = await repository.readJson(filePath, {});
    expect(result).toEqual({name: "test", count: 2});
  });

  it("lists account ids", async () => {
    await repository.ensureDir(path.join(tempDir, "accounts", "a1"));
    await repository.ensureDir(path.join(tempDir, "accounts", "b2"));
    const ids = await repository.listAccountIds(tempDir);
    expect(ids).toEqual(["a1", "b2"]);
  });
});
