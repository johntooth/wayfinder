import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const resolveSession = vi.fn();
const resolveEffectivePermissions = vi.fn();
const listBySession = vi.fn();
const getObject = vi.fn();
const authorizeSessionAccess = vi.fn();

vi.mock("@/lib/container", () => ({
  getContainer: () => ({
    resolveSession,
    resolveEffectivePermissions,
    repos: { sessionUploads: { listBySession } },
    objectStorage: { get: getObject },
  }),
}));

vi.mock("@/lib/session-token", () => ({
  getSessionTokenFromRequest: (req: NextRequest) => req.headers.get("x-test-token"),
  getImpersonationCookieFromRequest: (req: NextRequest) => req.headers.get("x-test-impersonation"),
}));

vi.mock("@/lib/oversight", () => ({ resolveCanOversee: async () => false }));
vi.mock("@/lib/session-access", () => ({
  authorizeSessionAccess: (...args: unknown[]) => authorizeSessionAccess(...args),
  accessError: (status: number) => (status === 404 ? "Session not found" : "Forbidden"),
}));

const { GET } = await import("./route");

const request = (token: string | null = "token"): NextRequest => {
  const headers = new Headers();
  if (token) headers.set("x-test-token", token);
  return new NextRequest("http://localhost/api/chat/session-1/uploads/upload-1", { headers });
};

const context = (uploadId = "upload-1") => ({
  params: Promise.resolve({ sessionId: "session-1", uploadId }),
});

beforeEach(() => {
  resolveSession.mockReset().mockResolvedValue({ userId: "user-1", isAdmin: false });
  resolveEffectivePermissions.mockReset().mockResolvedValue({ data: new Set() });
  authorizeSessionAccess.mockReset().mockResolvedValue({ authorized: true });
  listBySession.mockReset().mockResolvedValue({
    data: [{ id: "upload-1", filename: "contract.pdf", mimeType: "application/pdf", storagePath: "session/session-1/contract.pdf" }],
  });
  getObject.mockReset().mockResolvedValue({ data: Buffer.from("pdf bytes") });
});

describe("GET /api/chat/[sessionId]/uploads/[uploadId]", () => {
  it("refuses a request with no session token", async () => {
    const response = await GET(request(null), context());

    expect(response.status).toBe(401);
    expect(getObject).not.toHaveBeenCalled();
  });

  it("refuses a caller with no access to the session, reading nothing from storage", async () => {
    authorizeSessionAccess.mockResolvedValue({ authorized: false, status: 403 });

    const response = await GET(request(), context());

    expect(response.status).toBe(403);
    expect(getObject).not.toHaveBeenCalled();
  });

  it("answers 404 for an upload that belongs to another session", async () => {
    const response = await GET(request(), context("upload-elsewhere"));

    expect(response.status).toBe(404);
    expect(getObject).not.toHaveBeenCalled();
  });

  it("sends the stored file as an attachment", async () => {
    const response = await GET(request(), context());

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("application/pdf");
    expect(response.headers.get("Content-Disposition")).toBe('attachment; filename="contract.pdf"');
    expect(Buffer.from(await response.arrayBuffer()).toString()).toBe("pdf bytes");
  });

  it("lets an approver read the file as well as the session's senders", async () => {
    await GET(request(), context());

    expect(authorizeSessionAccess).toHaveBeenCalledWith(
      expect.anything(),
      "session-1",
      "user-1",
      false,
      { requireSend: false, allowApprover: true },
    );
  });
});
