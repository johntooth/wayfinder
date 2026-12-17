import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const resolveSession = vi.fn();
const resolveEffectivePermissions = vi.fn();
const findSessionRun = vi.fn();
const authorizeSessionAccess = vi.fn();

vi.mock("@/lib/container", () => ({
  getContainer: () => ({
    resolveSession,
    resolveEffectivePermissions,
    repos: { extractionRuns: { findSessionRun } },
  }),
}));

vi.mock("@/lib/session-token", () => ({
  getSessionTokenFromRequest: () => "token",
  getImpersonationCookieFromRequest: () => null,
}));

vi.mock("@/lib/session-access", () => ({
  authorizeSessionAccess: (...args: unknown[]) => authorizeSessionAccess(...args),
  accessError: () => "Access denied",
}));

vi.mock("@/lib/oversight", () => ({ resolveCanOversee: async () => false }));

const { GET } = await import("./route");

const SESSION_ID = "44444444-4444-4444-4444-444444444444";

const request = (nodeId: string): NextRequest =>
  new NextRequest(`http://localhost/api/sessions/${SESSION_ID}/analyse/${nodeId}/evidence-table`);

beforeEach(() => {
  resolveSession.mockReset().mockResolvedValue({ userId: "user-1", isAdmin: false });
  resolveEffectivePermissions.mockReset().mockResolvedValue({ data: new Set() });
  authorizeSessionAccess.mockReset().mockResolvedValue({ authorized: true });
  findSessionRun.mockReset().mockResolvedValue({ data: null });
});

describe("GET /api/sessions/[sessionId]/analyse/[nodeId]/evidence-table", () => {
  it("answers 404 for a step id that is not a step id, without reading the run", async () => {
    const response = await GET(request("not-a-uuid"), {
      params: Promise.resolve({ sessionId: SESSION_ID, nodeId: "not-a-uuid" }),
    });

    expect(response.status).toBe(404);
    expect(findSessionRun).not.toHaveBeenCalled();
  });

  it("answers 404 when a well-formed step has no analysis", async () => {
    const nodeId = "55555555-5555-4555-8555-555555555555";
    const response = await GET(request(nodeId), { params: Promise.resolve({ sessionId: SESSION_ID, nodeId }) });

    expect(response.status).toBe(404);
    expect(findSessionRun).toHaveBeenCalledWith(SESSION_ID, nodeId);
  });
});
