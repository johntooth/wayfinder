import type { Container } from "~api/lib/container";
import { viewerIsSessionApprover } from "./routers/session";

// Whether the viewer may open a session under the ordinary access rules: owner,
// participant, assigned approver, or oversight. Checked without enrolling anyone
// as a participant (unlike opening a collaborate link), because looking at a
// decision's lineage must never grant access to the sessions behind it.
export const canOpenSession = async (
  container: Container,
  sessionId: string,
  viewer: { userId: string; canOverride: boolean },
): Promise<boolean> => {
  const session = await container.repos.sessions.findById(sessionId);
  if (session.error || !session.data) return false;
  const flow = await container.repos.flows.findById(session.data.flowId);
  if (flow.error || !flow.data) return false;

  const isOwnerOrAdmin = viewer.canOverride || session.data.userId === viewer.userId;
  const isApprover = isOwnerOrAdmin
    ? false
    : await viewerIsSessionApprover(container, viewer.userId, sessionId);
  const access = await container.useCases.resolveSessionAccess.execute({
    session: session.data,
    flow: flow.data,
    userId: viewer.userId,
    isAdmin: viewer.canOverride,
    isApprover,
    allowAutoEnrol: false,
  });
  return !access.error;
};
