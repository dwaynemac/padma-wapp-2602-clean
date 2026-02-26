import crypto from "node:crypto";
import type {RequestHandler} from "express";
import type {Logger} from "pino";
import type {AppConfig} from "../config.js";
import {AppError} from "../errors.js";

export function apiKeyAuth(config: AppConfig, logger: Logger): RequestHandler {
  const authLogger = logger.child({component: "auth"});

  return (req, _res, next) => {
    const apiKey = req.header("x-api-key");
    if (apiKey === config.apiKey) {
      return next();
    }

    authLogger.warn(
      {
        path: req.path,
        ip: req.ip,
        hasApiKeyHeader: typeof apiKey === "string",
        providedApiKeyFingerprint: apiKey ? secretFingerprint(apiKey) : null,
        expectedApiKeyFingerprint: secretFingerprint(config.apiKey)
      },
      "Unauthorized request"
    );
    return next(new AppError(401, "UNAUTHORIZED", "Invalid or missing API key"));
  };
}

function secretFingerprint(value: string): {length: number; sha256_8: string} {
  return {
    length: value.length,
    sha256_8: crypto.createHash("sha256").update(value).digest("hex").slice(0, 8)
  };
}
