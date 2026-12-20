import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { verifyWorkloadAssertionToken } from "@wayfinder/shared";
import { middleware } from "./middleware";

const buildRequest = (pathname: string, sessionToken?: string): NextRequest => {
  const headers = new Headers();
  if (sessionToken) {
    headers.set("cookie", `better-auth.session_token=${sessionToken}`);
  }
  return new NextRequest(new URL(`http://localhost:3000${pathname}`), { headers });
};

describe("middleware — /register access", () => {
  it("does not redirect /register to /admin even when a session cookie is present", async () => {
    // Middleware cannot validate session expiry against the DB, so it must never
    // redirect /register. The register page server component handles auth redirects.
    const response = await middleware(buildRequest("/register", "any-token-value"));

    expect(response.headers.get("location")).toBeNull();
  });

  it("lets an unauthenticated visitor reach /register", async () => {
    const response = await middleware(buildRequest("/register"));

    expect(response.headers.get("location")).toBeNull();
  });
});

describe("middleware — /login access", () => {
  it("lets an unauthenticated visitor reach /login", async () => {
    const response = await middleware(buildRequest("/login"));

    expect(response.headers.get("location")).toBeNull();
  });
});

describe("middleware — protected routes", () => {
  it("redirects unauthenticated access to a protected route to /login", async () => {
    const response = await middleware(buildRequest("/chats"));

    expect(response.status).toBe(307);
    expect(new URL(response.headers.get("location") ?? "").pathname).toBe("/login");
  });

  it("allows access to a protected route when a session cookie is present", async () => {
    // Session validity is checked server-side in the layout, not in middleware.
    const response = await middleware(buildRequest("/chats", "any-token-value"));

    expect(response.headers.get("location")).toBeNull();
  });
});

describe("middleware — proxying /api to the backend (ADR-079 §3)", () => {
  const secret = "w".repeat(32);

  const withApiEnvironment = async (run: () => Promise<void>) => {
    const saved = { origin: process.env.API_INTERNAL_URL, secret: process.env.WORKLOAD_ASSERTION_SECRET };
    process.env.API_INTERNAL_URL = "http://api.internal:3001";
    process.env.WORKLOAD_ASSERTION_SECRET = secret;
    try {
      await run();
    } finally {
      if (saved.origin === undefined) delete process.env.API_INTERNAL_URL;
      else process.env.API_INTERNAL_URL = saved.origin;
      if (saved.secret === undefined) delete process.env.WORKLOAD_ASSERTION_SECRET;
      else process.env.WORKLOAD_ASSERTION_SECRET = saved.secret;
    }
  };

  const apiRequest = (pathAndQuery: string, headers: Record<string, string> = {}): NextRequest =>
    new NextRequest(new URL(`http://acme.example.com${pathAndQuery}`), {
      headers: { host: "acme.example.com", ...headers },
    });

  it("rewrites an /api request to the API, keeping the path and query", async () => {
    await withApiEnvironment(async () => {
      const response = await middleware(apiRequest("/api/trpc/user.me?batch=1"));

      expect(response.headers.get("x-middleware-rewrite")).toBe("http://api.internal:3001/api/trpc/user.me?batch=1");
    });
  });

  it("adds a fresh assertion bound to the browser's host", async () => {
    await withApiEnvironment(async () => {
      const response = await middleware(apiRequest("/api/trpc/user.me"));

      const token = response.headers.get("x-middleware-request-x-workload-assertion") ?? "";
      expect(await verifyWorkloadAssertionToken(token, [secret])).toMatchObject({
        workload: "web",
        audience: "api",
        host: "acme.example.com",
      });
      expect(response.headers.get("x-middleware-request-x-wayfinder-host")).toBe("acme.example.com");
    });
  });

  it("replaces an assertion the browser tried to supply", async () => {
    await withApiEnvironment(async () => {
      const response = await middleware(
        apiRequest("/api/trpc/user.me", { "x-workload-assertion": "forged", "x-wayfinder-host": "victim.example.com" }),
      );

      expect(response.headers.get("x-middleware-request-x-workload-assertion")).not.toBe("forged");
      expect(response.headers.get("x-middleware-request-x-wayfinder-host")).toBe("acme.example.com");
    });
  });

  // Next's proxy rewrites Host to the API's own address, so the API rebuilds
  // absolute URLs (the certificate sign-in redirect, its Secure cookie) from
  // these two instead.
  it("tells the API the protocol the browser used, overwriting any it supplied", async () => {
    await withApiEnvironment(async () => {
      const response = await middleware(
        new NextRequest(new URL("https://acme.example.com/api/auth/cert"), {
          headers: { host: "acme.example.com", "x-wayfinder-proto": "http" },
        }),
      );

      expect(response.headers.get("x-middleware-request-x-wayfinder-proto")).toBe("https");
    });
  });

  it("does not demand a session cookie for an API call, because the API checks the session itself", async () => {
    await withApiEnvironment(async () => {
      const response = await middleware(apiRequest("/api/auth/sign-in/email"));

      expect(response.headers.get("location")).toBeNull();
      expect(response.headers.get("x-middleware-rewrite")).not.toBeNull();
    });
  });
});
