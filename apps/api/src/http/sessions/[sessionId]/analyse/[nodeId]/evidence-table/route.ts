import { z } from "zod";
import { evidenceTableKey } from "@wayfinder/application";
import type { ResolvedSession } from "@wayfinder/adapters";
import { getContainer } from "~api/lib/container";
import { withPrincipal } from "~api/lib/with-principal";
import { accessError, authorizeSessionAccess } from "~api/lib/session-access";
import { resolveCanOversee } from "~api/lib/oversight";

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

const stepId = z.string().guid();

async function handleGET(
  principal: ResolvedSession,
  { params }: { params: Promise<{ sessionId: string; nodeId: string }> },
): Promise<Response> {
  const { sessionId, nodeId } = await params;
  // A step id is a UUID; anything else names no analysis, and would otherwise
  // reach the uuid column as a server error.
  if (!stepId.safeParse(nodeId).success) {
    return Response.json({ error: "No analysis for this step" }, { status: 404 });
  }
  const container = getContainer();

  // Knowing the session id is not authorisation: the owner, an admin and an
  // approver of the session may download what the analysis found.
  const canOverride = await resolveCanOversee(container, principal);
  const access = await authorizeSessionAccess(container, sessionId, principal.userId, canOverride, {
    requireSend: false,
    allowApprover: true,
  });
  if (!access.authorized) {
    return Response.json({ error: accessError(access.status) }, { status: access.status });
  }

  const run = await container.repos.extractionRuns.findSessionRun(sessionId, nodeId);
  if (run.error) return Response.json({ error: "Server error" }, { status: 500 });
  if (!run.data) return Response.json({ error: "No analysis for this step" }, { status: 404 });

  const bytes = await container.objectStorage.get(evidenceTableKey(run.data.id));
  if (bytes.error) {
    return Response.json({ error: "document_unavailable" }, { status: 410 });
  }

  return new Response(bytes.data as unknown as BodyInit, {
    status: 200,
    headers: {
      "Content-Type": XLSX_MIME,
      "Content-Disposition": `attachment; filename="evidence-table-${run.data.id.slice(0, 8)}.xlsx"`,
      "Content-Length": String(bytes.data.length),
    },
  });
}

export const GET = (
  req: Request,
  context: { params: Promise<{ sessionId: string; nodeId: string }> },
): Promise<Response> => withPrincipal(req, (principal) => handleGET(principal, context));
