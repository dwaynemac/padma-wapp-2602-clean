import {expressErrorHandler} from "@appsignal/nodejs";
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import cors from "cors";
import express, {type Express} from "express";
import type {Logger} from "pino";
import type {AppConfig} from "./config.js";
import {apiKeyAuth} from "./middleware/apiKeyAuth.js";
import {createErrorHandler, notFoundHandler} from "./middleware/errorHandler.js";
import {createRequestLogger} from "./middleware/requestLogger.js";
import {createAccountsRouter} from "./routes/accounts.js";
import {createContactsRouter} from "./routes/contacts.js";
import {createHealthRouter} from "./routes/health.js";
import type {AccountManagerPort} from "./services/accountManager.js";

interface CreateAppOptions {
  config: AppConfig;
  logger: Logger;
  accountManager: AccountManagerPort;
  startedAtMs?: number;
}

export function createApp({config, logger, accountManager, startedAtMs = Date.now()}: CreateAppOptions): Express {
  const app = express();
  app.disable("x-powered-by");
  const webClientDir = resolveWebClientDir();
  const webClientExists = fs.existsSync(webClientDir);
  const webClientIndexFile = path.join(webClientDir, "index.html");

  app.use(createRequestLogger(config, logger));
  app.use(
    cors({
      origin: parseCorsOrigin(config.corsOrigin)
    })
  );
  app.use(express.json({limit: "1mb"}));

  logger.info({webClientDir, webClientExists}, "Configured example web client static path");
  if (!webClientExists) {
    logger.warn({webClientDir}, "Example web client directory not found");
  }

  app.use("/health", createHealthRouter(startedAtMs));
  app.get(/^\/web-client$/, (_req, res) => {
    res.redirect(302, "/web-client/");
  });
  app.use("/web-client", (req, res, next) => {
    if (!webClientExists) {
      logger.error({webClientDir, path: req.originalUrl}, "web-client request failed because static directory is missing");
      res.status(500).json({
        error: {
          code: "INTERNAL_ERROR",
          message: "Example web client assets are missing on this server",
          details: {webClientDir}
        }
      });
      return;
    }

    if (!fs.existsSync(webClientIndexFile)) {
      logger.error({webClientIndexFile, path: req.originalUrl}, "web-client request failed because index.html is missing");
      res.status(500).json({
        error: {
          code: "INTERNAL_ERROR",
          message: "Example web client index.html is missing",
          details: {webClientIndexFile}
        }
      });
      return;
    }

    next();
  });
  app.use("/web-client", express.static(webClientDir));
  app.use("/web-client", (req, res) => {
    logger.warn({path: req.originalUrl}, "web-client asset not found");
    res.status(404).json({
      error: {
        code: "BAD_REQUEST",
        message: `Web client asset not found: ${req.originalUrl}`
      }
    });
  });

  app.use(apiKeyAuth(config, logger));
  app.use("/accounts", createAccountsRouter({accountManager, logger}));
  app.use("/accounts", createContactsRouter({accountManager, logger}));

  app.use(notFoundHandler);
  app.use(expressErrorHandler());
  app.use(createErrorHandler(logger, config.nodeEnv));

  return app;
}

function parseCorsOrigin(value: string): true | string | string[] {
  if (value.trim() === "*") {
    return true;
  }

  const parts = value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

  return parts.length <= 1 ? (parts[0] || true) : parts;
}

function resolveWebClientDir(): string {
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(moduleDir, "..", "web-client");
}
