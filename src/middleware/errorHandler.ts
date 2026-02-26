import type {ErrorRequestHandler, RequestHandler} from "express";
import type {Logger} from "pino";
import {AppError} from "../errors.js";

export const notFoundHandler: RequestHandler = (req, _res, next) => {
  next(new AppError(404, "BAD_REQUEST", `Route not found: ${req.method} ${req.originalUrl}`));
};

export function createErrorHandler(logger: Logger, nodeEnv: string): ErrorRequestHandler {
  return (error, req, res, _next) => {
    const requestLogger = ((req as any).log as Logger | undefined) ?? logger;
    const appError = error instanceof AppError
      ? error
      : new AppError(500, "INTERNAL_ERROR", "Unexpected server error");

    requestLogger[appError.statusCode >= 500 ? "error" : "warn"](
      {
        err: error,
        code: appError.code,
        statusCode: appError.statusCode
      },
      appError.message
    );

    res.status(appError.statusCode).json({
      error: {
        code: appError.code,
        message: appError.message,
        details: appError.details,
        ...(nodeEnv === "development" && !(error instanceof AppError) && error instanceof Error
          ? {stack: error.stack}
          : {})
      }
    });
  };
}
