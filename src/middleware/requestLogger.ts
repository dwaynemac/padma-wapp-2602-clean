import crypto from "node:crypto";
import type {RequestHandler} from "express";
import pino from "pino";
import pinoHttpImport from "pino-http";
import type {Logger} from "pino";
import type {AppConfig} from "../config.js";

const pinoHttp = pinoHttpImport as unknown as (options: Record<string, unknown>) => RequestHandler;

export function createRequestLogger(config: AppConfig, logger: Logger): RequestHandler {
  const httpLogger = logger.child({component: "http"});

  return pinoHttp({
    logger: httpLogger,
    genReqId: (req: any, res: any) => {
      const requestId = (req.headers["x-request-id"] as string | undefined) || crypto.randomUUID();
      res.setHeader("x-request-id", requestId);
      return requestId;
    },
    customLogLevel: (_req: any, res: any, err: unknown) => {
      if (err || res.statusCode >= 500) return "error";
      if (res.statusCode >= 400) return "warn";
      if (config.nodeEnv === "development") return "debug";
      return "info";
    },
    customProps: (req: any) => ({
      requestId: (req as any).id
    }),
    serializers: {
      req(req: any) {
        const serialized = pino.stdSerializers.req(req);
        return config.logHttpBody
          ? {...serialized, body: (req as any).body}
          : serialized;
      },
      res: pino.stdSerializers.res,
      err: pino.stdSerializers.err
    }
  });
}
