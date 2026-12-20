import type { ErrorRequestHandler } from "express";
import type { Container } from "~api/lib/container";

export const errorHandler =
  (container: Container): ErrorRequestHandler =>
  (err, req, res, _next) => {
    const message = err instanceof Error ? err.message : String(err);
    const stack = err instanceof Error ? err.stack ?? null : null;

    void container.services.errorLogger.log({
      level: "error",
      message,
      stack,
      page: req.originalUrl,
      metadata: { method: req.method },
    });

    // A stream that fails part-way has already sent its status; all that is left
    // is to end it.
    if (res.headersSent) {
      res.end();
      return;
    }
    // The message stays in the error log. Failures from the trust gate land here,
    // so the caller may have proved nothing about who they are.
    res.status(500).json({ error: { code: "INTERNAL_ERROR" } });
  };
