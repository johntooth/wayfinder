import { NextResponse, type NextRequest } from "next/server";
import type { ResolvedSession } from "@wayfinder/adapters";
import { getContainer } from "@/lib/container";
import { withPrincipal } from "@/lib/with-principal";
import { accessError, authorizeSessionAccess } from "@/lib/session-access";
import { resolveCanOversee } from "@/lib/oversight";

// The stored file, for the session's owner, its participants and approvers. A
// session that received a handoff's documents offers them the same way, so the
// new owner can open what was carried (ADR-077 §3).
async function handleGET(
  req: NextRequest,
  principal: ResolvedSession,
  { params }: { params: Promise<{ sessionId: string; uploadId: string }> },
): Promise<NextResponse> {
  const { sessionId, uploadId } = await params;
  const container = getContainer();

  const canOverride = await resolveCanOversee(container, principal);
  const access = await authorizeSessionAccess(container, sessionId, principal.userId, canOverride, {
    requireSend: false,
    allowApprover: true,
  });
  if (!access.authorized) {
    return NextResponse.json({ error: accessError(access.status) }, { status: access.status });
  }

  const listResult = await container.repos.sessionUploads.listBySession(sessionId);
  if (listResult.error) return NextResponse.json({ error: "Server error" }, { status: 500 });

  const upload = listResult.data.find((candidate) => candidate.id === uploadId);
  if (!upload) return NextResponse.json({ error: "Upload not found" }, { status: 404 });

  const stored = await container.objectStorage.get(upload.storagePath);
  if (stored.error) return NextResponse.json({ error: "Upload not found" }, { status: 404 });

  return new NextResponse(new Uint8Array(stored.data), {
    status: 200,
    headers: {
      "Content-Type": upload.mimeType,
      "Content-Disposition": `attachment; filename="${upload.filename}"`,
      "Content-Length": String(stored.data.length),
      "Cache-Control": "no-store",
    },
  });
}

async function handleDELETE(
  req: NextRequest,
  principal: ResolvedSession,
  { params }: { params: Promise<{ sessionId: string; uploadId: string }> },
): Promise<NextResponse> {
  const { sessionId, uploadId } = await params;
  const container = getContainer();


  const canOverride = await resolveCanOversee(container, principal);
  const access = await authorizeSessionAccess(container, sessionId, principal.userId, canOverride, {
    requireSend: true,
    allowApprover: false,
  });
  if (!access.authorized) {
    return NextResponse.json({ error: accessError(access.status) }, { status: access.status });
  }

  const listResult = await container.repos.sessionUploads.listBySession(sessionId);
  if (listResult.error) return NextResponse.json({ error: "Server error" }, { status: 500 });

  const upload = listResult.data.find((u) => u.id === uploadId);
  if (!upload) return NextResponse.json({ error: "Upload not found" }, { status: 404 });

  const removeResult = await container.useCases.removeSessionUpload.execute(uploadId);
  if (removeResult.error) return NextResponse.json({ error: "Failed to remove upload" }, { status: 500 });

  // Drop the upload's chunks so its content is no longer retrievable.
  await container.repos.documentChunks.deleteByStoragePath(upload.storagePath);

  // Best-effort blob cleanup — the row is already gone, so a storage failure must
  // not surface as an error to the user.
  await container.objectStorage.delete(upload.storagePath).catch(() => undefined);

  return NextResponse.json({ ok: true });
}

// Resolution and the audit actor scope are one operation, so a route cannot
// obtain a principal without the scope that attributes what it does (ADR-060 §3a).
export const GET = (
  req: NextRequest,
  context: { params: Promise<{ sessionId: string; uploadId: string }> },
): Promise<NextResponse> =>
  withPrincipal(req, (principal) => handleGET(req, principal, context));
export const DELETE = (
  req: NextRequest,
  context: { params: Promise<{ sessionId: string; uploadId: string }> },
): Promise<NextResponse> =>
  withPrincipal(req, (principal) => handleDELETE(req, principal, context));
