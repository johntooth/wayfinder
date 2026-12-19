import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { isAnotherOrganisation, type DecisionLineage } from "@wayfinder/domain";
import type { Container } from "~api/lib/container";
import { buildLineageView, type HandoffPayload } from "~api/lib/decision-lineage-view";
import { authenticatedProcedure, canOversee, router } from "../trpc";
import { canOpenSession } from "../session-openable";
import { toTrpcError } from "../trpc-errors";

const notAllowed = () =>
  new TRPCError({ code: "FORBIDDEN", message: "You do not have access to this case." });

// The sessions whose assignee is in a different organisation from the one who
// held the deciding session (ADR-075 §6). Read now rather than frozen with the
// lineage, so it follows where people are today.
const sessionsInAnotherOrganisation = async (
  container: Container,
  lineage: DecisionLineage,
): Promise<ReadonlySet<string>> => {
  const assigneeIds = lineage.sessions.flatMap((session) => (session.assigneeUserId ? [session.assigneeUserId] : []));
  const users = await container.repos.users.findByIds([...new Set(assigneeIds)]);
  if (users.error) throw toTrpcError(users.error);
  const organisationOf = new Map(users.data.map((user) => [user.id, user.organisationId ?? null]));
  const organisationOfSession = (session: { assigneeUserId: string | null }): string | null =>
    session.assigneeUserId ? (organisationOf.get(session.assigneeUserId) ?? null) : null;
  const deciding = lineage.sessions.find((session) => session.id === lineage.decidingSessionId);
  const own = deciding ? organisationOfSession(deciding) : null;
  return new Set(
    lineage.sessions
      .filter((session) => isAnotherOrganisation(own, organisationOfSession(session)))
      .map((session) => session.id),
  );
};

// A decision's lineage and the case behind it (ADR-077 §5). Reads here show only
// what the viewer's access to each session allows.
export const caseRouter = router({
  // The case, its sessions and the handoffs between them. Opens to anyone who
  // can open at least one of its sessions; the payloads of handoffs come from
  // `handoff.listForSession` and `case.lineage`, each behind its own check.
  get: authenticatedProcedure.input(z.object({ caseId: z.string().guid() })).query(async ({ ctx, input }) => {
    const [found, handoffs] = await Promise.all([
      ctx.container.repos.cases.findById(input.caseId),
      ctx.container.repos.sessionHandoffs.listByCase(input.caseId),
    ]);
    if (found.error) throw toTrpcError(found.error);
    if (handoffs.error) throw toTrpcError(handoffs.error);
    if (!found.data) throw new TRPCError({ code: "NOT_FOUND", message: "Case not found." });

    const sessionIds = [
      ...new Set(handoffs.data.flatMap((handoff) => (handoff.toSessionId ? [handoff.fromSessionId, handoff.toSessionId] : [handoff.fromSessionId]))),
    ];
    const viewer = { userId: ctx.userId, canOverride: canOversee(ctx) };
    const openable = await Promise.all(sessionIds.map((sessionId) => canOpenSession(ctx.container, sessionId, viewer)));
    if (!openable.some(Boolean)) throw notAllowed();

    return {
      case: found.data,
      sessions: sessionIds.map((id, index) => ({ id, openable: openable[index]! })),
      handoffs: handoffs.data.map((handoff) => ({
        id: handoff.id,
        fromSessionId: handoff.fromSessionId,
        toSessionId: handoff.toSessionId,
        toFlowId: handoff.toFlowId,
        status: handoff.status,
        inputsSha256: handoff.inputsSha256,
        resultSha256: handoff.resultSha256,
      })),
    };
  }),

  // What fed a decision, as the viewer may see it. The lineage itself was frozen
  // into the decision's record; only the visibility is worked out here.
  lineage: authenticatedProcedure.input(z.object({ approvalId: z.string().guid() })).query(async ({ ctx, input }) => {
    const approval = await ctx.container.repos.approvals.findById(input.approvalId);
    if (approval.error) throw toTrpcError(approval.error);
    if (!approval.data) throw new TRPCError({ code: "NOT_FOUND", message: "Approval not found." });
    const lineage = approval.data.recordSnapshot?.lineage as DecisionLineage | undefined;
    if (!lineage) throw new TRPCError({ code: "NOT_FOUND", message: "This decision did not follow a handoff." });

    const canAudit = canOversee(ctx);
    const viewer = { userId: ctx.userId, canOverride: canAudit };
    const openableSessionIds = new Set<string>();
    for (const session of lineage.sessions) {
      if (await canOpenSession(ctx.container, session.id, viewer)) openableSessionIds.add(session.id);
    }
    if (!canAudit && !openableSessionIds.has(lineage.decidingSessionId)) throw notAllowed();

    const handoffPayloads = new Map<string, HandoffPayload>();
    for (const handoff of lineage.handoffs) {
      const row = await ctx.container.repos.sessionHandoffs.findById(handoff.id);
      if (row.error) throw toTrpcError(row.error);
      if (row.data) handoffPayloads.set(handoff.id, { inputs: row.data.inputs, result: row.data.result });
    }

    const otherOrganisationSessionIds = await sessionsInAnotherOrganisation(ctx.container, lineage);
    return buildLineageView({ lineage, handoffPayloads, openableSessionIds, otherOrganisationSessionIds, canAudit });
  }),
});
