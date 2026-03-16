import http from "node:http";
import crypto from "node:crypto";
import dotenv from "dotenv";
import {loadConfig, configForLog} from "./config.js";
import {createLogger} from "./logger.js";
import {createApp} from "./app.js";
import {AuthFileRepository} from "./services/authFileRepository.js";
import {AccountManager} from "./services/accountManager.js";
import {SqliteRepository} from "./services/sqliteRepository.js";

async function main(): Promise<void> {
  dotenv.config({
    // In local development/test, prefer the repo's .env values over any inherited shell variables.
    override: process.env.NODE_ENV !== "production"
  });

  const config = loadConfig();
  const logger = createLogger(config);
  const startedAtMs = Date.now();

  logger.info(
    {
      config: configForLog(config),
      apiKeyFingerprint: secretFingerprint(config.apiKey)
    },
    "Starting wapp-contacts-api"
  );

  const authFileRepository = new AuthFileRepository(logger.child({component: "auth-fs"}));
  const sqliteRepository = new SqliteRepository(`${config.dataDir}/app.sqlite`, logger.child({component: "sqlite"}));
  const accountManager = new AccountManager(config, logger, authFileRepository, sqliteRepository);
  await accountManager.initialize();

  const app = createApp({config, logger, accountManager, startedAtMs});
  const server = http.createServer(app);

  server.listen(config.port, () => {
    logger.info({port: config.port}, "Server listening");
  });

  const shutdown = async (signal: NodeJS.Signals) => {
    logger.info({signal}, "Shutting down");
    server.close((error) => {
      if (error) {
        logger.error({err: error}, "Error while closing HTTP server");
      }
    });
    await accountManager.shutdown();
    process.exit(0);
  };

  process.on("SIGINT", () => {
    void shutdown("SIGINT");
  });
  process.on("SIGTERM", () => {
    void shutdown("SIGTERM");
  });
}

function secretFingerprint(value: string): {length: number; sha256_8: string} {
  return {
    length: value.length,
    sha256_8: crypto.createHash("sha256").update(value).digest("hex").slice(0, 8)
  };
}

main().catch((error) => {
  // eslint-disable-next-line no-console
  console.error(error);
  process.exit(1);
});
