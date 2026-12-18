import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { triggerInputsOfSnapshot } from "@wayfinder/domain";
import { authenticatedProcedure, canOversee, router, type TrpcContext } from "../trpc";
import { discoverablePublishedFlows } from "../discoverable-flows";
import { canOpenSession } from "../session-openable";
import { toTrpcError } from "../trpc-errors";
import { canEditFlow } from "./flow";

type Caller = TrpcContext & { userId: string };

// Handoff configuration follows the "Hand off between flows" permission, as the
// Triggers dialog follows the webhook one: owning the flow is not enough on its
// own (ADR-075 §6).
const requireHandoffAuthor = (ctx: Caller): void => {
  if (ctx.isAdmin || ctx.permissions.has("flow:handoff")) return;
  throw new TRPCError({ code: "FORBIDDEN", message: "You do not have permission to hand off between flows." });
};

const requireFlowEditor = async (ctx: Caller, flowId: string): Promise<void> => {
  if (!(await canEditFlow(ctx.container, flowId, ctx.userId, canOversee(ctx)))) {
    throw new TRPCError({ code: "FORBIDDEN", message: "You do not have permission to edit this flow." });
  }
};

// The handoff step editor and a flow's acceptance setting read and write through
// here (ADR-075).
export const handoffRouter = router({
  // The flows a step in `flowId` could hand off to: those the author can see,
  // marked with whether they accept this flow yet.
  candidateTargets: authenticatedProcedure
    .input(z.object({ flowId: z.string().guid() }))
    .query(async ({ ctx, input }) => {
      requireHandoffAuthor(ctx);
      await requireFlowEditor(ctx, input.flowId);
      const flows = await discoverablePublishedFlows(ctx);
      return flows
        .filter((flow) => flow.id !== input.flowId && flow.flowType === "guided")
        .map((flow) => ({
          id: flow.id,
          name: flow.name,
          acceptsThisFlow: (flow.acceptsHandoffsFrom ?? []).includes(input.flowId),
        }));
    }),

  // The inputs a target's published version declares, which the step maps.
  targetInputs: authenticatedProcedure
    .input(z.object({ flowId: z.string().guid() }))
    .query(async ({ ctx, input }) => {
      requireHandoffAuthor(ctx);
      const visible = (await discoverablePublishedFlows(ctx)).some((flow) => flow.id === input.flowId);
      const version = visible ? await ctx.container.repos.flowVersions.latestPublished(input.flowId) : null;
      if (version?.error) throw toTrpcError(version.error);
      if (!version?.data) throw new TRPCError({ code: "NOT_FOUND", message: "That flow is not published." });
      return triggerInputsOfSnapshot(version.data.snapshot);
    }),

  // Which flows may start this one, and the flows an author could add.
  acceptance: authenticatedProcedure
    .input(z.object({ flowId: z.string().guid() }))
    .query(async ({ ctx, input }) => {
      requireHandoffAuthor(ctx);
      await requireFlowEditor(ctx, input.flowId);
      const [flow, visible] = await Promise.all([
        ctx.container.repos.flows.findById(input.flowId),
        discoverablePublishedFlows(ctx),
      ]);
      if (flow.error) throw toTrpcError(flow.error);
      return {
        sourceFlowIds: flow.data?.acceptsHandoffsFrom ?? [],
        candidates: visible
          .filter((candidate) => candidate.id !== input.flowId && candidate.flowType === "guided")
          .map((candidate) => ({ id: candidate.id, name: candidate.name })),
      };
    }),

  setAcceptance: authenticatedProcedure
    .input(z.object({ flowId: z.string().guid(), sourceFlowIds: z.array(z.string().guid()).max(100) }))
    .mutation(async ({ ctx, input }) => {
      requireHandoffAuthor(ctx);
      await requireFlowEditor(ctx, input.flowId);
      const result = await ctx.container.useCases.setHandoffAcceptance.execute(input);
      if (result.error) throw toTrpcError(result.error);
      return { sourceFlowIds: result.data.acceptsHandoffsFrom ?? [] };
    }),

  // What a session sent and received, with the payloads. Behind the same access
  // as the session itself, since the payloads are part of what it holds.
  listForSession: authenticatedProcedure
    .input(z.object({ sessionId: z.string().guid() }))
    .query(async ({ ctx, input }) => {
      const viewer = { userId: ctx.userId, canOverride: canOversee(ctx) };
      if (!(await canOpenSession(ctx.container, input.sessionId, viewer))) {
        throw new TRPCError({ code: "FORBIDDEN", message: "You do not have access to this session." });
      }
      const handoffs = await ctx.container.repos.sessionHandoffs.listForSession(input.sessionId);
      if (handoffs.error) throw toTrpcError(handoffs.error);
      return handoffs.data.map((handoff) => ({
        id: handoff.id,
        caseId: handoff.caseId,
        fromSessionId: handoff.fromSessionId,
        toSessionId: handoff.toSessionId,
        toFlowId: handoff.toFlowId,
        mode: handoff.mode,
        status: handoff.status,
        inputs: handoff.inputs,
        inputsSha256: handoff.inputsSha256,
        result: handoff.result,
        resultSha256: handoff.resultSha256,
        carriedDocuments: handoff.carriedDocuments,
      }));
    }),
});
