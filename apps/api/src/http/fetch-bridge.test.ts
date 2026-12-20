import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { afterEach, describe, expect, it } from "vitest";
import { bridgeRouteHandler, toWebHeaders } from "./fetch-bridge";

let server: Server | null = null;
afterEach(() => {
  server?.close();
  server = null;
});

const serve = (register: (app: express.Express) => void): string => {
  const app = express();
  register(app);
  server = app.listen(0);
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};

describe("toWebHeaders", () => {
  it("copies single and repeated headers", () => {
    const headers = toWebHeaders({ "x-one": "1", "x-many": ["a", "b"], "x-skip": undefined });

    expect(headers.get("x-one")).toBe("1");
    expect(headers.get("x-many")).toBe("a, b");
    expect(headers.has("x-skip")).toBe(false);
  });
});

describe("bridgeRouteHandler", () => {
  // Behind the web proxy the Host header is the API's internal address, so a
  // handler that builds an absolute URL from request.url must see the browser's.
  it("builds request.url from the browser-facing host and protocol the web tier forwarded", async () => {
    const baseUrl = serve((app) =>
      app.get("/api/where", bridgeRouteHandler(async (request) => Response.json({ url: request.url }))),
    );

    const response = await fetch(`${baseUrl}/api/where?x=1`, {
      headers: { "x-wayfinder-host": "acme.example.com", "x-wayfinder-proto": "https" },
    });

    expect(await response.json()).toEqual({ url: "https://acme.example.com/api/where?x=1" });
  });

  it("falls back to the transport host and protocol for a caller that forwarded none", async () => {
    const baseUrl = serve((app) =>
      app.get("/api/where", bridgeRouteHandler(async (request) => Response.json({ url: request.url }))),
    );

    const response = await fetch(`${baseUrl}/api/where`, { headers: { "x-wayfinder-proto": "gopher" } });

    expect(await response.json()).toEqual({ url: `${baseUrl}/api/where` });
  });

  it("gives the handler the method, url, headers, query and route params", async () => {
    const baseUrl = serve((app) =>
      app.post(
        "/api/things/:thingId",
        bridgeRouteHandler(async (request, context) => {
          const { thingId } = await context.params;
          return Response.json({
            method: request.method,
            thingId,
            search: new URL(request.url).search,
            header: request.headers.get("x-test"),
            body: await request.json(),
          });
        }),
      ),
    );

    const response = await fetch(`${baseUrl}/api/things/42?a=1`, {
      method: "POST",
      headers: { "x-test": "yes", "content-type": "application/json" },
      body: JSON.stringify({ hello: "world" }),
    });

    expect(await response.json()).toEqual({
      method: "POST",
      thingId: "42",
      search: "?a=1",
      header: "yes",
      body: { hello: "world" },
    });
  });

  it("copies the status, every header and the body of the Response", async () => {
    const baseUrl = serve((app) =>
      app.get(
        "/api/thing",
        bridgeRouteHandler(async () => {
          const response = new Response("created", { status: 201, headers: { "x-extra": "1" } });
          response.headers.append("set-cookie", "a=1");
          response.headers.append("set-cookie", "b=2");
          return response;
        }),
      ),
    );

    const response = await fetch(`${baseUrl}/api/thing`);

    expect(response.status).toBe(201);
    expect(response.headers.get("x-extra")).toBe("1");
    expect(response.headers.getSetCookie()).toEqual(["a=1", "b=2"]);
    expect(await response.text()).toBe("created");
  });

  it("streams a body chunk by chunk instead of buffering it", async () => {
    const baseUrl = serve((app) =>
      app.get(
        "/api/stream",
        bridgeRouteHandler(async () => {
          const encoder = new TextEncoder();
          const body = new ReadableStream<Uint8Array>({
            async start(controller) {
              controller.enqueue(encoder.encode("first\n"));
              await new Promise((resolve) => setTimeout(resolve, 300));
              controller.enqueue(encoder.encode("second\n"));
              controller.close();
            },
          });
          return new Response(body, { headers: { "content-type": "text/event-stream" } });
        }),
      ),
    );

    const response = await fetch(`${baseUrl}/api/stream`);
    const reader = response.body!.getReader();
    const startedAt = Date.now();
    const first = await reader.read();
    const firstAfterMs = Date.now() - startedAt;

    expect(new TextDecoder().decode(first.value)).toBe("first\n");
    expect(firstAfterMs).toBeLessThan(250);
  });

  it("aborts the handler's signal when the client disconnects", async () => {
    let aborted = false;
    const baseUrl = serve((app) =>
      app.get(
        "/api/hang",
        bridgeRouteHandler(async (request) => {
          await new Promise<void>((resolve) => {
            request.signal.addEventListener("abort", () => {
              aborted = true;
              resolve();
            });
          });
          return new Response(null, { status: 204 });
        }),
      ),
    );

    const controller = new AbortController();
    const pending = fetch(`${baseUrl}/api/hang`, { signal: controller.signal }).catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 100));
    controller.abort();
    await pending;
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(aborted).toBe(true);
  });

  // A destroyed response never emits "drain", so a write loop that waits only on
  // it would hold the handler's stream, and everything it buffers, for ever.
  it("cancels the handler's stream when the client disconnects mid-stream", async () => {
    let cancelled = false;
    const baseUrl = serve((app) =>
      app.get(
        "/api/events",
        bridgeRouteHandler(async () => {
          const chunk = new Uint8Array(64 * 1024);
          const body = new ReadableStream<Uint8Array>({
            async pull(controller) {
              await new Promise((resolve) => setTimeout(resolve, 5));
              controller.enqueue(chunk);
            },
            cancel() {
              cancelled = true;
            },
          });
          return new Response(body, { headers: { "content-type": "text/event-stream" } });
        }),
      ),
    );

    const controller = new AbortController();
    const response = await fetch(`${baseUrl}/api/events`, { signal: controller.signal });
    await response.body!.getReader().read();
    controller.abort();
    await new Promise((resolve) => setTimeout(resolve, 300));

    expect(cancelled).toBe(true);
  });

  it("answers 500 without leaking the message when the handler throws", async () => {
    const baseUrl = serve((app) =>
      app.get(
        "/api/boom",
        bridgeRouteHandler(async () => {
          throw new Error("secret detail");
        }),
      ),
    );

    const response = await fetch(`${baseUrl}/api/boom`);

    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain("secret detail");
  });
});
