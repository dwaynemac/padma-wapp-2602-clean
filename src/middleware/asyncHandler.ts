import type {Request, RequestHandler, Response} from "express";

// Express 4 does not forward rejected route promises to its error middleware.
export function asyncHandler(handler: (req: Request, res: Response) => Promise<void>): RequestHandler {
  return async (req, res, next) => {
    try {
      await handler(req, res);
    } catch (error) {
      next(error);
    }
  };
}
