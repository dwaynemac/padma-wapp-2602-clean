import {jest} from "@jest/globals";

describe("initializeAppsignal", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = {...originalEnv};
    jest.resetModules();
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it("can be imported safely when AppSignal is disabled", async () => {
    delete process.env.APPSIGNAL_ACTIVE;
    delete process.env.APPSIGNAL_PUSH_API_KEY;
    delete process.env.APPSIGNAL_APP_NAME;

    const module = await import("../src/appsignal.js");

    expect(module.initializeAppsignal()).toBeNull();
  });
});
