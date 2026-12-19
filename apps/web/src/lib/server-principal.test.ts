import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  cookies: [] as { name: string; value: string }[],
  viewer: vi.fn(),
}));

vi.mock("next/headers", () => ({ cookies: async () => ({ getAll: () => mocks.cookies }) }));
vi.mock("@/trpc/server", () => ({ createApiClient: () => ({ user: { viewer: { query: mocks.viewer } } }) }));

import { resolveServerPrincipal } from "./server-principal";

describe("resolveServerPrincipal", () => {
  beforeEach(() => {
    mocks.cookies = [];
    mocks.viewer.mockReset();
  });

  it("does not ask the API when there is no session cookie", async () => {
    const result = await resolveServerPrincipal();

    expect(result).toEqual({ hasSessionCookie: false, principal: null });
    expect(mocks.viewer).not.toHaveBeenCalled();
  });

  it("returns the principal the API reports for a session cookie", async () => {
    mocks.cookies = [{ name: "better-auth.session_token", value: "abc" }];
    mocks.viewer.mockResolvedValue({
      authenticated: true,
      userId: "user-1",
      isAdmin: true,
      impersonatorId: null,
      permissions: [],
    });

    const result = await resolveServerPrincipal();

    expect(result).toEqual({
      hasSessionCookie: true,
      principal: { userId: "user-1", isAdmin: true, impersonatorId: null },
    });
  });

  it("reports a cookie that no longer resolves as signed out, not as an error", async () => {
    mocks.cookies = [{ name: "__Secure-better-auth.session_token", value: "stale" }];
    mocks.viewer.mockResolvedValue({
      authenticated: false,
      userId: null,
      isAdmin: false,
      impersonatorId: null,
      permissions: [],
    });

    const result = await resolveServerPrincipal();

    expect(result).toEqual({ hasSessionCookie: true, principal: null });
  });
});
