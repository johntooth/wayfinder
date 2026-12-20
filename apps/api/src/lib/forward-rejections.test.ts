import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { afterEach, describe, expect, it } from "vitest";
import { forwardRejections } from "./forward-rejections";

let server: Server | null = null;
afterEach(() => {
  server?.close();
  server = null;
});

describe("forwardRejections", () => {
  it("hands a rejected handler to the error handler", async () => {
    const app = express();
    app.get(
      "/boom",
      forwardRejections(async () => {
        throw new Error("db down");
      }),
    );
    app.use((error: Error, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
      response.status(500).json({ caught: error.message });
    });
    server = app.listen(0);

    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/boom`);

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ caught: "db down" });
  });
});
