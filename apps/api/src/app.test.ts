import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HmacWorkloadAssertionSigner, SingleOrgResolver } from "@wayfinder/adapters";
import { ok, type IClock } from "@wayfinder/domain";
import { buildApp, type AppDependencies } from "./app";
import type { Container } from "~api/lib/container";

vi.mock("~api/lib/container", () => ({ getContainer: () => { throw new Error("handlers must not run in this test"); } }));

const SECRET = "s".repeat(32);
const clock: IClock = { now: () => new Date(1_800_000_000 * 1000) };

let server: Server | null = null;
afterEach(() => {
  server?.close();
  server = null;
});

const start = (): string => {
  const container = {
    env: { N8N_WEBHOOK_SECRET: "n8n", WORKLOAD_ASSERTION_SECRET: SECRET },
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), fatal: vi.fn() },
    useCases: {
      getSystemHealth: { execute: async () => ok({ database: "up", secretDetail: "should stay behind the gate" }) },
    },
    services: { auditLogger: { log: async () => ok(true as const) }, errorLogger: { log: vi.fn() } },
    resolveSession: async () => null,
  } as unknown as Container;
  const dependencies: AppDependencies = {
    orgResolver: new SingleOrgResolver({ orgId: "default", slug: "default", status: "active" }),
    clock,
  };
  server = buildApp(container, dependencies).listen(0);
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};

const assertion = () => new HmacWorkloadAssertionSigner(SECRET, "web", clock).sign("localhost:3000");

describe("GET /health", () => {
  it("answers liveness only, with no credential and no container call", async () => {
    const baseUrl = start();

    const response = await fetch(`${baseUrl}/health`);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
  });
});

describe("GET /health/details", () => {
  it("is denied without an assertion", async () => {
    const baseUrl = start();

    const response = await fetch(`${baseUrl}/health/details`);

    expect(response.status).toBe(401);
  });

  it("is denied with an assertion but no session", async () => {
    const baseUrl = start();

    const response = await fetch(`${baseUrl}/health/details`, {
      headers: { "x-workload-assertion": await assertion(), "x-wayfinder-host": "localhost:3000" },
    });

    expect(response.status).toBe(401);
  });
});

describe("a request sent straight to the API port", () => {
  it.each([
    ["GET", "/api/trpc/user.me"],
    ["POST", "/api/chat/abc/stream"],
    ["GET", "/api/branding/logo"],
    ["POST", "/api/auth/sign-in/email"],
    ["GET", "/api/anything-that-does-not-exist"],
    ["POST", "/v1/webhooks/n8n/session-1"],
  ])("is denied for %s %s", async (method, path) => {
    const baseUrl = start();

    const response = await fetch(`${baseUrl}${path}`, { method });

    expect(response.status).toBe(401);
  });
});

describe("a request with an undecodable assertion", () => {
  it("is denied, and the API keeps serving", async () => {
    const baseUrl = start();

    const denied = await fetch(`${baseUrl}/api/trpc/user.me`, {
      headers: { "x-workload-assertion": "A.A", "x-wayfinder-host": "localhost:3000" },
    });
    const next = await fetch(`${baseUrl}/health`);

    expect(denied.status).toBe(401);
    expect(next.status).toBe(200);
  });
});

describe("the removed management routes", () => {
  it.each([
    ["GET", "/v1/users"],
    ["POST", "/v1/errors"],
  ])("%s %s is not served", async (method, path) => {
    const baseUrl = start();

    const response = await fetch(`${baseUrl}${path}`, { method });

    expect(response.status).not.toBe(200);
  });
});
