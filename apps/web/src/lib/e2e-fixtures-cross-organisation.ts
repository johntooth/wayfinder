import { canonicalJson } from "@wayfinder/domain";
import { sha256Hex } from "@wayfinder/adapters";
import type { Container } from "./container";
import { unwrap } from "./e2e-fixtures";

const SEED_PARTNER_ORGANISATION_SLUG = "e2e-seed-partner-organisation";
const SEED_PARTNER_EMAIL = "e2e-seed-partner@example.test";
const SEED_FLOW_NAME = "E2E SEED Cross-organisation Flow";

// A decided approval whose lineage runs through a session held by someone in
// another organisation. The viewer is the E2E admin, who has no organisation, so
// the partner's session is "another organisation" to them. The partner user and
// organisation persist between runs (teardown clears only the admin's data), so
// they are found before they are created.
export const seedCrossOrganisationLineage = async (
  container: Container,
  ownerUserId: string,
): Promise<{ approvalId: string }> => {
  const found = unwrap(await container.repos.organisations.findBySlug(SEED_PARTNER_ORGANISATION_SLUG), "find partner organisation");
  const organisation =
    found ??
    unwrap(
      await container.repos.organisations.create({ name: "E2E SEED Partner Organisation", slug: SEED_PARTNER_ORGANISATION_SLUG }),
      "create partner organisation",
    );

  const existing = unwrap(await container.repos.users.findByEmail(SEED_PARTNER_EMAIL), "find partner user");
  const partner =
    existing ??
    unwrap(
      await container.repos.users.create({ email: SEED_PARTNER_EMAIL, name: "Partner Reviewer", organisationId: organisation.id }),
      "create partner user",
    );
  if (partner.organisationId !== organisation.id) {
    unwrap(await container.repos.users.update(partner.id, { organisationId: organisation.id }), "place partner user");
  }

  const flow = unwrap(
    await container.useCases.createFlow.execute({
      name: SEED_FLOW_NAME,
      description: "Seeded flow for a decision whose lineage crosses an organisation",
      expertRole: "Case Officer",
      ownerUserId,
    }),
    "create cross-organisation flow",
  );
  const reviewNode = unwrap(
    await container.useCases.createFlowNode.execute({
      flowId: flow.id,
      type: "conversational",
      name: "Review",
      positionX: 120,
      positionY: 120,
      config: { aiInstruction: "Review.", doneWhen: "Reviewed.", outputType: "unstructured" },
    }),
    "create cross-organisation node",
  );
  // A session only starts on a published flow, pinned to its recorded version.
  unwrap(await container.useCases.updateFlow.execute(flow.id, { status: "published" }), "publish cross-organisation flow");
  unwrap(
    await container.useCases.publishFlowVersion.execute({ flowId: flow.id, publishedByUserId: ownerUserId }),
    "publish cross-organisation flow version",
  );

  const upstream = unwrap(await container.useCases.startSession.execute({ flowId: flow.id, userId: partner.id }), "start partner session");
  const deciding = unwrap(await container.useCases.startSession.execute({ flowId: flow.id, userId: ownerUserId }), "start deciding session");

  const caseRow = unwrap(await container.repos.cases.create({ rootSessionId: upstream.id, title: "E2E SEED cross-organisation case" }), "create case");
  const inputs = { claim: "C-1" };
  const inputsSha256 = sha256Hex(canonicalJson(inputs));
  const handoffId = crypto.randomUUID();
  unwrap(
    await container.repos.sessionHandoffs.create({
      id: handoffId,
      caseId: caseRow.id,
      fromSessionId: upstream.id,
      fromNodeId: reviewNode.id,
      toFlowId: flow.id,
      toFlowVersionId: null,
      mode: "continue",
      inputs,
      inputsSha256,
    }),
    "create handoff",
  );
  unwrap(await container.repos.sessionHandoffs.update(handoffId, { toSessionId: deciding.id, status: "delivered" }), "deliver handoff");

  const approval = unwrap(
    await container.repos.approvals.create({
      sessionId: deciding.id,
      flowId: flow.id,
      nodeId: reviewNode.id,
      requestedByUserId: ownerUserId,
      approverSource: "first_level_supervisor",
      approverUserId: ownerUserId,
      status: "approved",
      recordSnapshot: {
        lineage: {
          decidingSessionId: deciding.id,
          decidedAt: new Date().toISOString(),
          sessions: [
            { id: deciding.id, flowId: flow.id, flowName: SEED_FLOW_NAME, flowVersionId: "", assigneeUserId: ownerUserId, outcome: "complete" },
            { id: upstream.id, flowId: flow.id, flowName: SEED_FLOW_NAME, flowVersionId: "", assigneeUserId: partner.id, outcome: "complete" },
          ],
          approvals: [],
          handoffs: [
            { id: handoffId, fromSessionId: upstream.id, fromNodeId: reviewNode.id, toSessionId: deciding.id, inputsSha256, resultSha256: null, carriedDocuments: [], superseded: false },
          ],
          documents: [],
          analyseRuns: [],
          knowledge: { documents: [], chunks: [], injected: [] },
        },
      },
    }),
    "create decided approval",
  );

  return { approvalId: approval.id };
};
