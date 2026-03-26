import {jest} from "@jest/globals";
import path from "node:path";
import {createRequire} from "node:module";
import {fileURLToPath} from "node:url";

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const appsignalPath = path.join(repoRoot, "appsignal.cjs");

describe("appsignal.cjs", () => {
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = {...originalEnv};
    jest.resetModules();
    delete require.cache[appsignalPath];
  });

  afterAll(() => {
    process.env = originalEnv;
    delete require.cache[appsignalPath];
  });

  it("can be required safely when AppSignal is disabled", () => {
    process.env.NODE_ENV = "production";
    process.env.APPSIGNAL_ACTIVE = "false";
    process.env.APPSIGNAL_APP_ENV = "test";
    delete process.env.APPSIGNAL_PUSH_API_KEY;
    delete process.env.APPSIGNAL_APP_NAME;

    expect(() => require(appsignalPath)).not.toThrow();
  });
});
