import path from "node:path";

export type NodeEnv = "development" | "test" | "production";

export interface AppConfig {
  nodeEnv: NodeEnv;
  port: number;
  apiKey: string;
  corsOrigin: string;
  appsignalActive: boolean;
  appsignalPushApiKey: string | null;
  appsignalAppName: string | null;
  appsignalAppEnv: string;
  appsignalHostname: string | null;
  dataDir: string;
  storeWriteMs: number;
  syncQuietWindowMs: number;
  syncTimeoutMs: number;
  logLevel: string;
  logPretty: boolean;
  logHttpBody: boolean;
  logBaileysEvents: boolean;
  logBaileysEventPayloads: boolean;
  logFile: string | null;
  logRedactSensitive: boolean;
}

function parseBoolean(value: string | undefined, fallback: boolean): boolean {
  if (typeof value === "undefined" || value === "") {
    return fallback;
  }

  return ["1", "true", "yes", "on"].includes(value.toLowerCase());
}

function parseNumber(value: string | undefined, fallback: number, fieldName: string): number {
  if (typeof value === "undefined" || value === "") {
    return fallback;
  }

  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`${fieldName} must be a positive number`);
  }

  return parsed;
}

function detectNodeEnv(value: string | undefined): NodeEnv {
  if (value === "production" || value === "test" || value === "development") {
    return value;
  }

  return "development";
}

function defaultLogLevel(nodeEnv: NodeEnv): string {
  if (nodeEnv === "test") return "warn";
  if (nodeEnv === "production") return "info";
  return "debug";
}

function defaultLogFile(nodeEnv: NodeEnv): string | null {
  if (nodeEnv === "development") {
    return path.resolve("./logs/app.log");
  }

  return null;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const nodeEnv = detectNodeEnv(env.NODE_ENV);
  const logLevel = env.LOG_LEVEL && env.LOG_LEVEL.trim() ? env.LOG_LEVEL.trim() : defaultLogLevel(nodeEnv);
  const logPrettyDefault = nodeEnv === "development";
  const logBaileysEventsDefault = nodeEnv === "development";
  const port = parseNumber(env.PORT, 3333, "PORT");
  const apiKey = env.API_KEY?.trim() || "changeme";
  const appsignalPushApiKey = env.APPSIGNAL_PUSH_API_KEY?.trim() || null;
  const appsignalAppName = env.APPSIGNAL_APP_NAME?.trim() || null;
  const appsignalAppEnv = env.APPSIGNAL_APP_ENV?.trim() || nodeEnv;
  const appsignalHostname = env.APPSIGNAL_HOSTNAME?.trim() || null;
  const appsignalActive = parseBoolean(env.APPSIGNAL_ACTIVE, false) && Boolean(appsignalPushApiKey && appsignalAppName);

  return {
    nodeEnv,
    port,
    apiKey,
    corsOrigin: env.CORS_ORIGIN?.trim() || "*",
    appsignalActive,
    appsignalPushApiKey,
    appsignalAppName,
    appsignalAppEnv,
    appsignalHostname,
    dataDir: path.resolve(env.DATA_DIR?.trim() || "./data"),
    storeWriteMs: parseNumber(env.STORE_WRITE_MS, 10_000, "STORE_WRITE_MS"),
    syncQuietWindowMs: parseNumber(env.SYNC_QUIET_WINDOW_MS, 2_000, "SYNC_QUIET_WINDOW_MS"),
    syncTimeoutMs: parseNumber(env.SYNC_TIMEOUT_MS, 30_000, "SYNC_TIMEOUT_MS"),
    logLevel,
    logPretty: parseBoolean(env.LOG_PRETTY, logPrettyDefault),
    logHttpBody: parseBoolean(env.LOG_HTTP_BODY, false),
    logBaileysEvents: parseBoolean(env.LOG_BAILEYS_EVENTS, logBaileysEventsDefault),
    logBaileysEventPayloads: parseBoolean(env.LOG_BAILEYS_EVENT_PAYLOADS, false),
    logFile: env.LOG_FILE?.trim() ? path.resolve(env.LOG_FILE.trim()) : defaultLogFile(nodeEnv),
    logRedactSensitive: parseBoolean(env.LOG_REDACT_SENSITIVE, true)
  };
}

export function configForLog(config: AppConfig): Record<string, unknown> {
  return {
    nodeEnv: config.nodeEnv,
    port: config.port,
    corsOrigin: config.corsOrigin,
    appsignal: {
      active: config.appsignalActive,
      appName: config.appsignalAppName,
      appEnv: config.appsignalAppEnv,
      hostname: config.appsignalHostname,
      hasPushApiKey: Boolean(config.appsignalPushApiKey)
    },
    dataDir: config.dataDir,
    storeWriteMs: config.storeWriteMs,
    syncQuietWindowMs: config.syncQuietWindowMs,
    syncTimeoutMs: config.syncTimeoutMs,
    logLevel: config.logLevel,
    logPretty: config.logPretty,
    logHttpBody: config.logHttpBody,
    logBaileysEvents: config.logBaileysEvents,
    logBaileysEventPayloads: config.logBaileysEventPayloads,
    logFile: config.logFile,
    logRedactSensitive: config.logRedactSensitive
  };
}
