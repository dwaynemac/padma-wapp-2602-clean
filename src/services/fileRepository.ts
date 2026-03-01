import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import type {Logger} from "pino";

export interface AccountPaths {
  baseDir: string;
  authDir: string;
  contactsFile: string;
  labelsFile: string;
  jidMappingsFile: string;
  messagesFile: string;
  stateFile: string;
}

export class FileRepository {
  constructor(private readonly logger: Logger) {}

  accountPaths(dataDir: string, accountId: string): AccountPaths {
    const baseDir = path.join(dataDir, "accounts", accountId);
    return {
      baseDir,
      authDir: path.join(baseDir, "auth"),
      contactsFile: path.join(baseDir, "contacts.json"),
      labelsFile: path.join(baseDir, "labels.json"),
      jidMappingsFile: path.join(baseDir, "jid-mappings.json"),
      messagesFile: path.join(baseDir, "messages.json"),
      stateFile: path.join(baseDir, "state.json")
    };
  }

  async ensureDir(dirPath: string): Promise<void> {
    const startedAt = Date.now();
    await fs.mkdir(dirPath, {recursive: true});
    this.logger.debug({dirPath, durationMs: Date.now() - startedAt}, "Ensured directory");
  }

  async ensureAccountDirectories(dataDir: string, accountId: string): Promise<AccountPaths> {
    const paths = this.accountPaths(dataDir, accountId);
    await this.ensureDir(path.join(dataDir, "accounts"));
    await this.ensureDir(paths.baseDir);
    await this.ensureDir(paths.authDir);
    return paths;
  }

  async exists(filePath: string): Promise<boolean> {
    try {
      await fs.access(filePath);
      return true;
    } catch {
      return false;
    }
  }

  async readJson<T>(filePath: string, fallback: T): Promise<T> {
    const startedAt = Date.now();
    try {
      const raw = await fs.readFile(filePath, "utf8");
      const parsed = JSON.parse(raw) as T;
      this.logger.debug(
        {filePath, bytes: Buffer.byteLength(raw), durationMs: Date.now() - startedAt},
        "Read JSON file"
      );
      return parsed;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        this.logger.debug({filePath, durationMs: Date.now() - startedAt}, "JSON file not found, using fallback");
        return fallback;
      }

      this.logger.error({err: error, filePath}, "Failed to read JSON file");
      throw error;
    }
  }

  async writeJsonAtomic(filePath: string, data: unknown): Promise<number> {
    const startedAt = Date.now();
    await this.ensureDir(path.dirname(filePath));
    const tempFile = `${filePath}.${crypto.randomBytes(6).toString("hex")}.tmp`;
    const json = `${JSON.stringify(data, null, 2)}\n`;
    await fs.writeFile(tempFile, json, "utf8");
    await fs.rename(tempFile, filePath);
    const bytes = Buffer.byteLength(json);
    this.logger.debug({filePath, bytes, durationMs: Date.now() - startedAt}, "Wrote JSON file");
    return bytes;
  }

  async removeDir(dirPath: string): Promise<void> {
    const startedAt = Date.now();
    await fs.rm(dirPath, {recursive: true, force: true});
    this.logger.debug({dirPath, durationMs: Date.now() - startedAt}, "Removed directory");
  }

  async listAccountIds(dataDir: string): Promise<string[]> {
    const accountsDir = path.join(dataDir, "accounts");
    try {
      const entries = await fs.readdir(accountsDir, {withFileTypes: true});
      return entries
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
        .sort((a, b) => a.localeCompare(b));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return [];
      }

      throw error;
    }
  }
}
