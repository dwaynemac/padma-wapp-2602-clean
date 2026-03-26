import {buildLoggerOptions} from "../src/logger.js";
import type {AppConfig} from "../src/config.js";

function baseConfig(): AppConfig {
  return {
    nodeEnv: "development",
    port: 3333,
    apiKey: "changeme",
    corsOrigin: "*",
    appsignalActive: false,
    appsignalPushApiKey: null,
    appsignalAppName: null,
    appsignalAppEnv: "development",
    appsignalHostname: null,
    dataDir: "/tmp/data",
    storeWriteMs: 10_000,
    syncQuietWindowMs: 2_000,
    syncTimeoutMs: 30_000,
    logLevel: "debug",
    logPretty: true,
    logHttpBody: false,
    logBaileysEvents: true,
    logBaileysEventPayloads: false,
    logFile: null,
    logRedactSensitive: true
  };
}

describe("logger options", () => {
  it("configures redaction paths", () => {
    const options = buildLoggerOptions(baseConfig());
    const redact = options.redact as {paths: string[]};
    expect(redact.paths).toContain('req.headers["x-api-key"]');
    expect(redact.paths).toContain("auth.creds");
  });

  it("disables redaction when configured", () => {
    const config = baseConfig();
    config.logRedactSensitive = false;
    const options = buildLoggerOptions(config);
    expect(options.redact).toBeUndefined();
  });
});
