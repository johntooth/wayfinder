import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Container } from "~api/lib/container";
import { errorHandler } from "./error-handler";

let server: Server | null = null;
afterEach(() => {
  server?.close();
  server = null;
});

const start = (route: express.RequestHandler) => {
  const log = vi.fn();
  const app = express();
  app.get("/boom", route);
  app.use(errorHandler({ services: { errorLogger: { log } } } as unknown as Container));
  server = app.listen(0);
  return { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, log };
};

describe("errorHandler", () => {
  // The gate sends its own failures here, so whatever reaches it may be answering
  // a caller who proved nothing: the detail goes to the error log, not the body.
  it("answers with a code only and logs the message", async () => {
    const { baseUrl, log } = start((_request, _response, next) => next(new Error("password authentication failed for user")));

    const response = await fetch(`${baseUrl}/boom`);

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: { code: "INTERNAL_ERROR" } });
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ message: "password authentication failed for user" }));
  });

  it("ends a response whose headers were already sent instead of writing them again", async () => {
    const { baseUrl, log } = start((_request, response, next) => {
      response.status(200).write("partial");
      next(new Error("failed mid-stream"));
    });

    const response = await fetch(`${baseUrl}/boom`);

    expect(response.status).toBe(200);
    expect(await response.text()).toBe("partial");
    expect(log).toHaveBeenCalledWith(expect.objectContaining({ message: "failed mid-stream" }));
  });
});
