import type {ApiErrorCode} from "./types/api.js";

export class AppError extends Error {
  status: number;
  statusCode: number;
  code: ApiErrorCode;
  details?: unknown;

  constructor(statusCode: number, code: ApiErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = "AppError";
    this.status = statusCode;
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}
