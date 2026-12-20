import type { NextFunction, Request, RequestHandler, Response } from "express";

// Express 4 ignores the promise an async handler returns, so a rejection becomes
// an unhandled rejection and ends the process. This hands it to the error
// handler instead, as Express 5 does itself.
export const forwardRejections =
  (handler: (request: Request, response: Response, next: NextFunction) => Promise<void>): RequestHandler =>
  (request, response, next) => {
    handler(request, response, next).catch(next);
  };
