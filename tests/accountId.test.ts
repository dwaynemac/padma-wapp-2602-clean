import {assertValidAccountId, isValidAccountId} from "../src/utils/accountId.js";

describe("accountId validation", () => {
  it("accepts valid values", () => {
    expect(isValidAccountId("crm_1")).toBe(true);
    expect(isValidAccountId("account-01")).toBe(true);
    expect(assertValidAccountId("A_123-z")).toBe("A_123-z");
  });

  it("rejects invalid values", () => {
    expect(isValidAccountId("")).toBe(false);
    expect(isValidAccountId("../secret")).toBe(false);
    expect(isValidAccountId("with space")).toBe(false);
    expect(() => assertValidAccountId("../secret")).toThrow();
  });
});
