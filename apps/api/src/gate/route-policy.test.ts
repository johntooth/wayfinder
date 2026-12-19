import { describe, expect, it } from "vitest";
import { classifyRoute } from "./route-policy";

describe("classifyRoute", () => {
  it.each([
    ["POST", "/api/auth/sign-in/email"],
    ["GET", "/api/auth/callback/microsoft"],
    ["GET", "/api/auth/cert"],
    ["GET", "/api/branding/logo"],
    ["POST", "/api/triggers/3f2a1b9c-0000-4000-8000-000000000001"],
    ["GET", "/api/trpc/settings.getBranding"],
    ["POST", "/api/trpc/user.me"],
  ])("lets %s %s through without a session", (method, path) => {
    expect(classifyRoute(method, path)).toBe("public");
  });

  it.each([
    ["POST", "/api/branding/logo"],
    ["DELETE", "/api/branding/logo"],
    ["POST", "/api/chat/abc/stream"],
    ["GET", "/api/sessions/abc/events"],
    ["GET", "/health/details"],
    ["GET", "/api/anything-new-is-gated-by-default"],
    ["GET", "/api/triggers/abc"],
  ])("requires a session for %s %s", (method, path) => {
    expect(classifyRoute(method, path)).toBe("session");
  });

  it("treats the signed n8n callback as a webhook", () => {
    expect(classifyRoute("POST", "/v1/webhooks/n8n/session-1")).toBe("webhook");
  });

  it("does not treat other webhook paths or methods as signed webhooks", () => {
    expect(classifyRoute("GET", "/v1/webhooks/n8n/session-1")).toBe("session");
    expect(classifyRoute("POST", "/v1/webhooks/other/session-1")).toBe("session");
    expect(classifyRoute("POST", "/v1/webhooks/n8n/session-1/extra")).toBe("session");
  });

  it("matches case-insensitively on the method and ignores a query string", () => {
    expect(classifyRoute("get", "/api/branding/logo?v=3")).toBe("public");
  });

  it("does not let a path trick reach the public allowlist", () => {
    expect(classifyRoute("GET", "/api/branding/logo/../../trpc/user.me")).toBe("session");
    expect(classifyRoute("GET", "/api/authx/anything")).toBe("session");
    expect(classifyRoute("GET", "/api/trpcx/anything")).toBe("session");
  });
});
