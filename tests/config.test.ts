import {loadConfig} from "../src/config.js";

describe("loadConfig", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = {...originalEnv};
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it("uses verbose defaults in development", () => {
    const config = loadConfig({
      NODE_ENV: "development",
      API_KEY: "abc"
    });

    expect(config.logLevel).toBe("debug");
    expect(config.logPretty).toBe(true);
    expect(config.logBaileysEvents).toBe(true);
    expect(config.logFile).toContain("/logs/app.log");
  });

  it("uses conservative defaults in production", () => {
    const config = loadConfig({
      NODE_ENV: "production",
      API_KEY: "abc"
    });

    expect(config.logLevel).toBe("info");
    expect(config.logPretty).toBe(false);
    expect(config.logBaileysEvents).toBe(false);
    expect(config.logBaileysEventPayloads).toBe(false);
    expect(config.logFile).toBeNull();
    expect(config.appsignalActive).toBe(false);
    expect(config.appsignalAppEnv).toBe("production");
  });

  it("keeps AppSignal disabled when required settings are missing", () => {
    const config = loadConfig({
      NODE_ENV: "production",
      API_KEY: "abc",
      APPSIGNAL_ACTIVE: "true",
      APPSIGNAL_APP_NAME: "wapp-2602"
    });

    expect(config.appsignalActive).toBe(false);
    expect(config.appsignalAppName).toBe("wapp-2602");
    expect(config.appsignalPushApiKey).toBeNull();
  });

  it("enables AppSignal when explicitly activated with required settings", () => {
    const config = loadConfig({
      NODE_ENV: "production",
      API_KEY: "abc",
      APPSIGNAL_ACTIVE: "true",
      APPSIGNAL_PUSH_API_KEY: "push-key",
      APPSIGNAL_APP_NAME: "wapp-2602",
      APPSIGNAL_APP_ENV: "railway-production",
      APPSIGNAL_HOSTNAME: "railway-node-1"
    });

    expect(config.appsignalActive).toBe(true);
    expect(config.appsignalPushApiKey).toBe("push-key");
    expect(config.appsignalAppName).toBe("wapp-2602");
    expect(config.appsignalAppEnv).toBe("railway-production");
    expect(config.appsignalHostname).toBe("railway-node-1");
  });
});
