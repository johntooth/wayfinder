import type { AddressInfo } from "net";
import express from "express";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Container } from "~api/lib/container";
import { buildWebhooksRouter } from "./webhooks";

const makeContainer = (applyAutoNodeResult: { execute: ReturnType<typeof vi.fn> }): Container =>
  ({
    useCases: { applyAutoNodeResult },
  }) as unknown as Container;

const startServer = (container: Container) => {
  const app = express();
  app.use(express.json());
  app.use("/v1/webhooks", buildWebhooksRouter(container));
  const server = app.listen(0);
  const { port } = server.address() as AddressInfo;
  return { server, url: `http://127.0.0.1:${port}/v1/webhooks/n8n/sess-1` };
};

let server: ReturnType<typeof startServer>["server"] | null = null;

const post = async (url: string, body: unknown) =>
  fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

afterEach(() => {
  server?.close();
  server = null;
});

describe("POST /v1/webhooks/n8n/:sessionId", () => {
  let applyAutoNodeResult: { execute: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    applyAutoNodeResult = { execute: vi.fn().mockResolvedValue({ data: { applied: true, advanced: true } }) };
  });

  it("applies a callback and advances", async () => {
    const started = startServer(makeContainer(applyAutoNodeResult));
    server = started.server;

    const body = { correlationId: "corr-1", nodeId: "node-1", status: "completed", data: { vendor: "Acme" } };
    const response = await post(started.url, body);

    expect(response.status).toBe(200);
    expect(applyAutoNodeResult.execute).toHaveBeenCalledWith({
      sessionId: "sess-1",
      correlationId: "corr-1",
      nodeId: "node-1",
      status: "completed",
      data: { vendor: "Acme" },
      message: undefined,
    });
  });

  it("returns 400 on a malformed body (missing nodeId)", async () => {
    const started = startServer(makeContainer(applyAutoNodeResult));
    server = started.server;

    const body = { status: "completed", data: {} };
    const response = await post(started.url, body);

    expect(response.status).toBe(400);
    expect(applyAutoNodeResult.execute).not.toHaveBeenCalled();
  });

  it("acknowledges a stale/duplicate callback with 200 and an ignored flag", async () => {
    applyAutoNodeResult.execute.mockResolvedValue({ data: { applied: false, advanced: false } });
    const started = startServer(makeContainer(applyAutoNodeResult));
    server = started.server;

    const body = { correlationId: "stale", nodeId: "node-1", status: "completed", data: {} };
    const response = await post(started.url, body);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { ignored: true } });
  });

  it("answers 500 when applying the callback throws, rather than leaving the rejection unhandled", async () => {
    applyAutoNodeResult.execute.mockRejectedValue(new Error("db down"));
    const started = startServer(makeContainer(applyAutoNodeResult));
    server = started.server;

    const body = { correlationId: "corr-1", nodeId: "node-1", status: "completed", data: {} };
    const response = await post(started.url, body);

    expect(response.status).toBe(500);
  });
});
