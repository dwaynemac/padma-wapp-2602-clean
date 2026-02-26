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
  });
});
