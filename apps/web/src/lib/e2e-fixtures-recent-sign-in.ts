// The seed for the recent-sign-in phase, in its own file: the approval fixtures
// already sit just under the source-size ceiling.

import type { Container } from "./container";
import { unwrap } from "./e2e-fixtures";

const SEED_RECENT_SIGN_IN_FLOW_NAME = "E2E SEED Recent Sign-in Flow";
const SEED_RECENT_SIGN_IN_SESSION_TITLE = "E2E SEED Recent Sign-in Session";

export const seedRecentSignInApproval = async (
  container: Container,
  ownerUserId: string,
): Promise<{ approvalId: string }> => {
  const flow = unwrap(
    await container.useCases.createFlow.execute({
      name: SEED_RECENT_SIGN_IN_FLOW_NAME,
      description: "Seeded flow whose approval needs the approver to have signed in recently",
      expertRole: "Procurement Officer",
      ownerUserId,
    }),
    "create recent sign-in flow",
  );

  const draftNode = unwrap(
    await container.useCases.createFlowNode.execute({
      flowId: flow.id,
      type: "conversational",
      name: "Draft the request",
      positionX: 120,
      positionY: 120,
      config: { aiInstruction: "Draft the purchase request.", doneWhen: "The request is drafted." },
    }),
    "create recent sign-in draft node",
  );

  const approvalNode = unwrap(
    await container.useCases.createFlowNode.execute({
      flowId: flow.id,
      type: "approval",
      name: "Manager sign-off",
      positionX: 420,
      positionY: 120,
      config: { approverSource: "first_level_supervisor", requireRecentSignIn: 5 },
    }),
    "create recent sign-in approval node",
  );

  unwrap(
    await container.useCases.createFlowEdge.execute({
      flowId: flow.id,
      fromNodeId: draftNode.id,
      toNodeId: approvalNode.id,
    }),
    "create recent sign-in edge",
  );

  unwrap(
    await container.useCases.updateFlow.execute(
      flow.id,
      { status: "published", visibility: { kind: "global" } },
      { canPublishToEveryone: true },
    ),
    "publish recent sign-in flow",
  );

  const session = unwrap(
    await container.useCases.startSession.execute({ flowId: flow.id, userId: ownerUserId }),
    "start recent sign-in session",
  );

  unwrap(
    await container.repos.sessions.update(session.id, {
      title: SEED_RECENT_SIGN_IN_SESSION_TITLE,
      currentNodeId: approvalNode.id,
      graphCheckpoint: { currentNodeId: approvalNode.id, advancedFrom: draftNode.id },
    }),
    "park recent sign-in session on the approval",
  );

  const approval = unwrap(
    await container.repos.approvals.create({
      sessionId: session.id,
      flowId: flow.id,
      nodeId: approvalNode.id,
      requestedByUserId: ownerUserId,
      approverSource: "first_level_supervisor",
      approverUserId: ownerUserId,
      status: "pending",
    }),
    "create pending recent sign-in approval",
  );

  return { approvalId: approval.id };
};
