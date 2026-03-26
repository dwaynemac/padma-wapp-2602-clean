import {AppError} from "../src/errors.js";

describe("AppError", () => {
  it("exposes both Express and internal status fields", () => {
    const details = {field: "x-api-key"};
    const error = new AppError(401, "UNAUTHORIZED", "Invalid or missing API key", details);

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe("AppError");
    expect(error.message).toBe("Invalid or missing API key");
    expect(error.status).toBe(401);
    expect(error.statusCode).toBe(401);
    expect(error.code).toBe("UNAUTHORIZED");
    expect(error.details).toEqual(details);
  });
});
