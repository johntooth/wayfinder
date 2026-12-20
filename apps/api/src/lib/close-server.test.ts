import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { closeServerWithin } from "./close-server";

let server: Server | null = null;
afterEach(() => {
  server?.closeAllConnections();
  server?.close();
  server = null;
});

const listen = (handler: Parameters<typeof createServer>[1]): Promise<string> =>
  new Promise((resolve) => {
    server = createServer(handler);
    server.listen(0, () => resolve(`http://127.0.0.1:${(server!.address() as AddressInfo).port}`));
  });

describe("closeServerWithin", () => {
  it("finishes once the grace period ends even while a stream is still open", async () => {
    const baseUrl = await listen((_request, response) => {
      response.writeHead(200, { "content-type": "text/event-stream" });
      response.write(": ping\n\n");
    });
    const streaming = await fetch(`${baseUrl}/events`);
    await streaming.body!.getReader().read();

    const startedAt = Date.now();
    await closeServerWithin(server!, 200);

    expect(Date.now() - startedAt).toBeLessThan(1_000);
    expect(server!.listening).toBe(false);
  });

  it("finishes at once when no request is in flight", async () => {
    const baseUrl = await listen((_request, response) => response.end("ok"));
    await (await fetch(`${baseUrl}/`)).text();

    const startedAt = Date.now();
    await closeServerWithin(server!, 5_000);

    expect(Date.now() - startedAt).toBeLessThan(1_000);
  });
});
