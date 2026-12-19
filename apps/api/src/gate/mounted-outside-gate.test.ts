import { describe, expect, it, vi } from "vitest";
import { SingleOrgResolver } from "@wayfinder/adapters";
import { buildApp } from "../app";
import type { Container } from "~api/lib/container";

vi.mock("~api/lib/container", () => ({ getContainer: () => ({}) }));

interface Layer {
  readonly name: string;
  readonly route?: { readonly path: string; readonly methods: Record<string, boolean> };
  readonly handle: { readonly stack?: readonly Layer[] };
  readonly regexp: RegExp;
}

// ADR-081 §1: a route mounted ahead of the gate would be reachable with no
// assertion, no org and no session. This reads the router's own stack, so a route
// added in the wrong place fails here rather than in production.
describe("the trust gate", () => {
  const container = {
    env: { N8N_WEBHOOK_SECRET: "n8n", WORKLOAD_ASSERTION_SECRET: "s".repeat(32) },
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), fatal: vi.fn() },
    useCases: {},
    services: { auditLogger: { log: vi.fn() }, errorLogger: { log: vi.fn() } },
    resolveSession: vi.fn(),
  } as unknown as Container;
  const app = buildApp(container, {
    orgResolver: new SingleOrgResolver({ orgId: "default", slug: "default", status: "active" }),
    clock: { now: () => new Date() },
  });
  const stack = (app as unknown as { _router: { stack: readonly Layer[] } })._router.stack;
  const gateIndex = stack.findIndex((layer) => layer.name === "requestTrustGateHandler");

  it("is mounted", () => {
    expect(gateIndex).toBeGreaterThan(-1);
  });

  it("has no route ahead of it other than GET /health", () => {
    const aheadOfGate = stack.slice(0, gateIndex).filter((layer) => layer.route || layer.handle.stack);

    const described = aheadOfGate.map((layer) =>
      layer.route ? `${Object.keys(layer.route.methods).join(",").toUpperCase()} ${layer.route.path}` : `router ${layer.regexp}`,
    );

    expect(described).toEqual(["GET /health"]);
  });

  it("leaves every API route and every router behind it", () => {
    const behindGate = stack.slice(gateIndex + 1).filter((layer) => layer.route);

    expect(behindGate.length).toBeGreaterThan(30);
  });
});
