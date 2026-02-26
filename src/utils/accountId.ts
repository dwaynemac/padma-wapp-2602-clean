import {AppError} from "../errors.js";

export const ACCOUNT_ID_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;

export function isValidAccountId(value: string): boolean {
  return ACCOUNT_ID_REGEX.test(value);
}

export function assertValidAccountId(value: string): string {
  if (!isValidAccountId(value)) {
    throw new AppError(400, "INVALID_ACCOUNT_ID", "Account ID must match ^[a-zA-Z0-9_-]{1,64}$");
  }

  return value;
}
