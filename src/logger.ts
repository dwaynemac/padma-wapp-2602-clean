import pino, {type Logger, type LoggerOptions} from "pino";
import type {AppConfig} from "./config.js";

export function buildLoggerOptions(config: AppConfig): LoggerOptions {
  return {
    level: config.logLevel,
    redact: config.logRedactSensitive
      ? {
          paths: [
            "req.headers.authorization",
            "req.headers.cookie",
            "req.headers[\"x-api-key\"]",
            "headers.authorization",
            "headers.cookie",
            "headers[\"x-api-key\"]",
            "auth.creds",
            "auth.keys",
            "*.apiKey",
            "apiKey"
          ],
          censor: "[REDACTED]"
        }
      : undefined
  };
}

function buildTransport(config: AppConfig) {
  const targets: any[] = [];

  if (config.logPretty && config.nodeEnv !== "test") {
    targets.push({
      target: "pino-pretty",
      level: config.logLevel,
      options: {
        colorize: true,
        singleLine: false,
        translateTime: "SYS:standard"
      }
    });
  } else {
    targets.push({
      target: "pino/file",
      level: config.logLevel,
      options: {destination: 1}
    });
  }

  if (config.logFile) {
    targets.push({
      target: "pino/file",
      level: config.logLevel,
      options: {
        destination: config.logFile,
        mkdir: true
      }
    });
  }

  return pino.transport({targets});
}

export function createLogger(config: AppConfig): Logger {
  const options = buildLoggerOptions(config);
  const transport = buildTransport(config);
  return pino(options, transport);
}

export function componentLogger(baseLogger: Logger, component: string, bindings: Record<string, unknown> = {}): Logger {
  return baseLogger.child({component, ...bindings});
}
