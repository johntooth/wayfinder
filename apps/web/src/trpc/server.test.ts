import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { verifyWorkloadAssertionToken } from "@wayfinder/shared";

const incoming = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock("next/headers", () => ({ headers: async () => incoming.headers }));
vi.mock("server-only", () => ({}));

import { buildApiHeaders } from "./server";

const secret = "w".repeat(32);

describe("buildApiHeaders", () => {
  beforeEach(() => {
    process.env.API_INTERNAL_URL = "http://api:3001";
    process.env.WORKLOAD_ASSERTION_SECRET = secret;
    incoming.headers = new Headers({
      host: "acme.example.com",
      cookie: "better-auth.session_token=abc",
      "x-forwarded-for": "203.0.113.9",
      authorization: "Bearer should-not-be-forwarded",
    });
  });
  afterEach(() => {
    delete process.env.API_INTERNAL_URL;
    delete process.env.WORKLOAD_ASSERTION_SECRET;
  });

  it("forwards the visitor's cookies and address, and nothing else of theirs", async () => {
    const headers = await buildApiHeaders();

    expect(headers.cookie).toBe("better-auth.session_token=abc");
    expect(headers["x-forwarded-for"]).toBe("203.0.113.9");
    expect(headers.authorization).toBeUndefined();
  });

  it("signs an assertion bound to the host the browser asked for", async () => {
    const headers = await buildApiHeaders();

    expect(headers["x-wayfinder-host"]).toBe("acme.example.com");
    expect(await verifyWorkloadAssertionToken(headers["x-workload-assertion"] ?? "", [secret])).toMatchObject({
      workload: "web",
      audience: "api",
      host: "acme.example.com",
    });
  });
});
