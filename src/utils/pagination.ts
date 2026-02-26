import {AppError} from "../errors.js";

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 500;

export function parseLimit(value: unknown): number {
  if (typeof value === "undefined") {
    return DEFAULT_LIMIT;
  }

  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new AppError(400, "BAD_REQUEST", "Query param 'limit' must be a positive integer");
  }

  return Math.min(parsed, MAX_LIMIT);
}

export function encodeOffsetCursor(offset: number): string {
  return Buffer.from(JSON.stringify({offset}), "utf8").toString("base64url");
}

export function decodeOffsetCursor(cursor: string | undefined): number {
  if (!cursor) {
    return 0;
  }

  try {
    const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as {offset?: unknown};
    if (!Number.isInteger(parsed.offset) || (parsed.offset as number) < 0) {
      throw new Error("Invalid cursor offset");
    }

    return parsed.offset as number;
  } catch (_error) {
    throw new AppError(400, "BAD_REQUEST", "Query param 'cursor' is invalid");
  }
}
