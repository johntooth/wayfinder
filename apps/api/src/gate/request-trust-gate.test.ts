import { createHmac } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HmacWorkloadAssertionSigner, HmacWorkloadAssertionVerifier, SingleOrgResolver } from "@wayfinder/adapters";
import { signWorkloadAssertionToken } from "@wayfinder/shared";
import { ok, type IClock, type NewAuditLog, type OrgBinding } from "@wayfinder/domain";
import { requestTrustGate, type TrustGateDependencies } from "./request-trust-gate";

const SECRET = "s".repeat(32);
const PREVIOUS_SECRET = "p".repeat(32);
const WEBHOOK_SECRET = "webhook-secret";
const HOST = "acme.example.com";
const NOW_SECONDS = 1_800_000_000;

const activeOrg: OrgBinding = { orgId: "org-1", slug: "acme", status: "active" };
const clock: IClock = { now: () => new Date(NOW_SECONDS * 1000) };

let server: Server | null = null;
afterEach(() => {
  server?.close();
  server = null;
});

interface Harness {
  readonly baseUrl: string;
  readonly audited: NewAuditLog[];
  readonly reached: string[];
}

const start = (overrides: Partial<TrustGateDependencies> = {}): Harness => {
  const audited: NewAuditLog[] = [];
  const reached: string[] = [];
  const dependencies: TrustGateDependencies = {
    verifier: new HmacWorkloadAssertionVerifier([SECRET, PREVIOUS_SECRET]),
    orgResolver: new SingleOrgResolver(activeOrg),
    clock,
    resolveSession: async (token) => (token === "good-session" ? { userId: "user-1" } : null),
    webhookSecretFor: () => WEBHOOK_SECRET,
    auditLogger: { log: async (entry) => (audited.push(entry), ok(true as const)) },
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), fatal: vi.fn() },
    ...overrides,
  };
  const app = express();
  app.use("/v1/webhooks", express.json({ verify: (req, _res, buf) => ((req as { rawBody?: Buffer }).rawBody = buf) }));
  app.use(requestTrustGate(dependencies));
  app.all("*", (req, res) => {
    reached.push(`${req.method} ${req.path}`);
    res.json({ ok: true });
  });
  server = app.listen(0);
  return { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, audited, reached };
};

const assertionFor = (host: string, secret = SECRET, issuedAt = NOW_SECONDS - 5): Promise<string> =>
  signWorkloadAssertionToken(secret, {
    workload: "web",
    audience: "api",
    host,
    issuedAt,
    expiresAt: issuedAt + 60,
  });

const signedHeaders = async (extra: Record<string, string> = {}, host = HOST) => ({
  "x-workload-assertion": await assertionFor(host),
  "x-wayfinder-host": host,
  ...extra,
});

describe("requestTrustGate on a session route", () => {
  it("lets a request through with a fresh assertion and a valid session", async () => {
    const harness = start();

    const response = await fetch(`${harness.baseUrl}/api/documents/abc`, {
      headers: await signedHeaders({ cookie: "better-auth.session_token=good-session" }),
    });

    expect(response.status).toBe(200);
    expect(harness.reached).toEqual(["GET /api/documents/abc"]);
    expect(harness.audited).toEqual([]);
  });

  it("denies and audits a request that carries no assertion, even with a valid session", async () => {
    const harness = start();

    const response = await fetch(`${harness.baseUrl}/api/documents/abc`, {
      headers: { cookie: "better-auth.session_token=good-session" },
    });

    expect(response.status).toBe(401);
    expect(harness.reached).toEqual([]);
    expect(harness.audited).toEqual([
      expect.objectContaining({
        action: "gate.denied",
        resourceType: "request",
        metadata: expect.objectContaining({ reason: "ASSERTION_MISSING", method: "GET", path: "/api/documents/abc" }),
      }),
    ]);
  });

  it("denies an assertion signed with a secret the API does not hold", async () => {
    const harness = start();

    const response = await fetch(`${harness.baseUrl}/api/documents/abc`, {
      headers: {
        "x-workload-assertion": await assertionFor(HOST, "x".repeat(32)),
        "x-wayfinder-host": HOST,
        cookie: "better-auth.session_token=good-session",
      },
    });

    expect(response.status).toBe(401);
    expect(harness.audited[0]?.metadata).toMatchObject({ reason: "ASSERTION_INVALID" });
  });

  it("accepts an assertion signed with the previous secret during rotation", async () => {
    const harness = start();

    const response = await fetch(`${harness.baseUrl}/api/documents/abc`, {
      headers: {
        "x-workload-assertion": await assertionFor(HOST, PREVIOUS_SECRET),
        "x-wayfinder-host": HOST,
        cookie: "better-auth.session_token=good-session",
      },
    });

    expect(response.status).toBe(200);
  });

  it("denies an assertion older than its 60 seconds", async () => {
    const harness = start();

    const response = await fetch(`${harness.baseUrl}/api/documents/abc`, {
      headers: {
        "x-workload-assertion": await assertionFor(HOST, SECRET, NOW_SECONDS - 61),
        "x-wayfinder-host": HOST,
        cookie: "better-auth.session_token=good-session",
      },
    });

    expect(response.status).toBe(401);
    expect(harness.audited[0]?.metadata).toMatchObject({ reason: "ASSERTION_EXPIRED", workload: "web" });
  });

  it("denies an assertion bound to another host than the one the caller names", async () => {
    const harness = start();

    const response = await fetch(`${harness.baseUrl}/api/documents/abc`, {
      headers: await signedHeaders({ "x-wayfinder-host": "other.example.com", cookie: "better-auth.session_token=good-session" }),
    });

    expect(response.status).toBe(401);
    expect(harness.audited[0]?.metadata).toMatchObject({ reason: "ASSERTION_HOST_MISMATCH" });
  });

  it("denies a valid assertion with no session", async () => {
    const harness = start();

    const response = await fetch(`${harness.baseUrl}/api/documents/abc`, { headers: await signedHeaders() });

    expect(response.status).toBe(401);
    expect(harness.audited[0]?.metadata).toMatchObject({ reason: "SESSION_REQUIRED", host: HOST });
  });

  it("denies a session that does not validate in the resolved org", async () => {
    const harness = start();

    const response = await fetch(`${harness.baseUrl}/api/documents/abc`, {
      headers: await signedHeaders({ cookie: "better-auth.session_token=session-from-another-org" }),
    });

    expect(response.status).toBe(401);
    expect(harness.audited[0]?.metadata).toMatchObject({ reason: "SESSION_REQUIRED" });
  });

  it("resolves the org by the assertion's host claim, never by Host or X-Forwarded-Host", async () => {
    const resolve = vi.fn(async () => ok(activeOrg));
    const harness = start({ orgResolver: { resolve } });

    await fetch(`${harness.baseUrl}/api/documents/abc`, {
      headers: await signedHeaders({
        host: "attacker.example.com",
        "x-forwarded-host": "attacker.example.com",
        cookie: "better-auth.session_token=good-session",
      }),
    });

    expect(resolve).toHaveBeenCalledWith(HOST);
    expect(resolve).not.toHaveBeenCalledWith("attacker.example.com");
  });

  it("denies a suspended org and audits it against that org", async () => {
    const suspended: OrgBinding = { ...activeOrg, status: "suspended" };
    const harness = start({ orgResolver: new SingleOrgResolver(suspended) });

    const response = await fetch(`${harness.baseUrl}/api/documents/abc`, {
      headers: await signedHeaders({ cookie: "better-auth.session_token=good-session" }),
    });

    expect(response.status).toBe(403);
    expect(harness.audited[0]?.metadata).toMatchObject({ reason: "ORG_SUSPENDED", orgId: "org-1" });
  });

  it("still denies the request when the audit write fails, and logs the failure", async () => {
    const error = vi.fn();
    const harness = start({
      auditLogger: { log: async () => { throw new Error("db down"); } },
      logger: { info: vi.fn(), warn: vi.fn(), error, debug: vi.fn(), fatal: vi.fn() },
    });

    const response = await fetch(`${harness.baseUrl}/api/documents/abc`);

    expect(response.status).toBe(401);
    expect(error).toHaveBeenCalledWith("Gate denial could not be audited", expect.objectContaining({ reason: "ASSERTION_MISSING" }));
  });
});

// Express 4 does not catch a rejected middleware promise: it becomes an unhandled
// rejection, which ends the API process. A dependency that throws must be denied
// through the error handler instead, and must never reach the route.
describe("requestTrustGate when a dependency throws", () => {
  it.each<[string, Partial<TrustGateDependencies>]>([
    ["the verifier", { verifier: { verify: async () => { throw new Error("bad input"); } } }],
    ["the org resolver", { orgResolver: { resolve: async () => { throw new Error("registry down"); } } }],
    ["the session lookup", { resolveSession: async () => { throw new Error("db down"); } }],
  ])("fails closed when %s throws", async (_name, overrides) => {
    const harness = start(overrides);

    const response = await fetch(`${harness.baseUrl}/api/documents/abc`, {
      headers: await signedHeaders({ cookie: "better-auth.session_token=good-session" }),
    });

    expect(response.status).toBe(500);
    expect(harness.reached).toEqual([]);
  });

  it("denies an assertion header that cannot be decoded", async () => {
    const harness = start();

    const response = await fetch(`${harness.baseUrl}/api/documents/abc`, {
      headers: { "x-workload-assertion": "A.A", "x-wayfinder-host": HOST },
    });

    expect(response.status).toBe(401);
    expect(harness.audited[0]?.metadata).toMatchObject({ reason: "ASSERTION_INVALID" });
  });
});

describe("requestTrustGate on a public route", () => {
  it("lets a request through with an assertion but no session", async () => {
    const harness = start();

    const response = await fetch(`${harness.baseUrl}/api/auth/sign-in/email`, {
      method: "POST",
      headers: await signedHeaders(),
    });

    expect(response.status).toBe(200);
  });

  it("leaves the user check on tRPC to its procedures, so the login page can call public ones", async () => {
    const harness = start();

    const response = await fetch(`${harness.baseUrl}/api/trpc/settings.getBranding`, { headers: await signedHeaders() });

    expect(response.status).toBe(200);
  });

  it("still denies a tRPC call that has no assertion", async () => {
    const harness = start();

    const response = await fetch(`${harness.baseUrl}/api/trpc/settings.getBranding`);

    expect(response.status).toBe(401);
  });

  it("denies a public route that has no assertion", async () => {
    const harness = start();

    const response = await fetch(`${harness.baseUrl}/api/auth/sign-in/email`, { method: "POST" });

    expect(response.status).toBe(401);
  });
});

describe("requestTrustGate on a signed webhook route", () => {
  const body = JSON.stringify({ nodeId: "n1", status: "completed" });
  const signature = (secret: string) => `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
  const post = (harness: Harness, headers: Record<string, string>) =>
    fetch(`${harness.baseUrl}/v1/webhooks/n8n/session-1`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body,
    });

  it("accepts a valid signature with no assertion and no session", async () => {
    const harness = start();

    const response = await post(harness, { "x-n8n-signature": signature(WEBHOOK_SECRET) });

    expect(response.status).toBe(200);
    expect(harness.reached).toEqual(["POST /v1/webhooks/n8n/session-1"]);
  });

  it("denies and audits a bad signature", async () => {
    const harness = start();

    const response = await post(harness, { "x-n8n-signature": signature("another-secret") });

    expect(response.status).toBe(401);
    expect(harness.reached).toEqual([]);
    expect(harness.audited[0]?.metadata).toMatchObject({ reason: "WEBHOOK_SIGNATURE_INVALID" });
  });

  it("denies a request with no signature", async () => {
    const harness = start();

    const response = await post(harness, {});

    expect(response.status).toBe(401);
  });

  it("denies every webhook when the org has no webhook secret", async () => {
    const harness = start({ webhookSecretFor: () => undefined });

    const response = await post(harness, { "x-n8n-signature": signature(WEBHOOK_SECRET) });

    expect(response.status).toBe(401);
  });

  it("denies a webhook for a suspended org even with a valid signature", async () => {
    const suspended: OrgBinding = { ...activeOrg, status: "suspended" };
    const harness = start({ orgResolver: new SingleOrgResolver(suspended) });

    const response = await post(harness, { "x-n8n-signature": signature(WEBHOOK_SECRET) });

    expect(response.status).toBe(403);
  });
});

describe("requestTrustGate with the signer the workers use", () => {
  it("accepts an assertion minted by HmacWorkloadAssertionSigner", async () => {
    const harness = start();
    const token = await new HmacWorkloadAssertionSigner(SECRET, "worker", clock).sign(HOST);

    const response = await fetch(`${harness.baseUrl}/api/auth/sign-in/email`, {
      method: "POST",
      headers: { "x-workload-assertion": token, "x-wayfinder-host": HOST },
    });

    expect(response.status).toBe(200);
  });
});
