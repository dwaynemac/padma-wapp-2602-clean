import fs from "node:fs/promises";
import path from "node:path";
import type {Logger} from "pino";

export interface AuthPaths {
  baseDir: string;
  authDir: string;
}

export class AuthFileRepository {
  constructor(private readonly logger: Logger) {}

  authPaths(dataDir: string, accountId: string): AuthPaths {
    const baseDir = path.join(dataDir, "accounts", accountId);
    return {
      baseDir,
      authDir: path.join(baseDir, "auth")
    };
  }

  async ensureAccountsDirectory(dataDir: string): Promise<void> {
    await this.ensureDirectory(path.join(dataDir, "accounts"));
  }

  async ensureAuthDirectory(dataDir: string, accountId: string): Promise<AuthPaths> {
    const paths = this.authPaths(dataDir, accountId);
    await this.ensureAccountsDirectory(dataDir);
    await this.ensureDirectory(paths.baseDir);
    await this.ensureDirectory(paths.authDir);
    return paths;
  }

  async ensureDirectory(dirPath: string): Promise<void> {
    const startedAt = Date.now();
    await fs.mkdir(dirPath, {recursive: true});
    this.logger.debug({dirPath, durationMs: Date.now() - startedAt}, "Ensured directory");
  }

  async pathExists(targetPath: string): Promise<boolean> {
    try {
      await fs.access(targetPath);
      return true;
    } catch {
      return false;
    }
  }

  async removeDirectory(dirPath: string): Promise<void> {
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
