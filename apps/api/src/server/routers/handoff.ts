import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  acceptedSourceFlowIds,
  canNameAcrossOrganisations,
  contributionSlotsOfSnapshot,
  expiredJoinSlots,   isAnotherOrganisation,
  joinStateOf,
  slotStatusesOf,
  sourceAllowsCaseAnalysis,
  triggerInputsOfSnapshot,
} from "@wayfinder/domain";
import { authenticatedProcedure, canOversee, router, type TrpcContext } from "../trpc";
import { discoverablePublishedFlows } from "../discoverable-flows";
import { flowsInAnotherOrganisation, organisationsOfFlows } from "../flow-organisations";
import { canOpenSession } from "../session-openable";
import { toTrpcError } from "../trpc-errors";
import { canEditFlow } from "./flow";

type Caller = TrpcContext & { userId: string };

const slotInput = z.object({
  key: z.string().max(60),
  label: z.string().max(120),
  sourceFlowIds: z.array(z.string().guid()).max(100),
  fields: z.array(z.object({ key: z.string().max(60), label: z.string().max(120) })).max(50),
  required: z.boolean(),
  deadline: z.object({ spec: z.string().max(20), anchor: z.enum(["flow_started", "node_reached"]) }).optional(),
});

// Handoff configuration follows the "Hand off between flows" permission, as the
// Triggers dialog follows the webhook one: owning the flow is not enough on its
// own (ADR-075 §6).
const requireHandoffAuthor = (ctx: Caller): void => {
  if (ctx.isAdmin || ctx.permissions.has("flow:handoff")) return;
  throw new TRPCError({ code: "FORBIDDEN", message: "You do not have permission to hand off between flows." });
};

// The flows `flowId` may name across organisations: those in its own, and the
// others only for a caller who holds `flow:handoff_cross_org` (ADR-075 §6). Each
// candidate says whether it is in another organisation, so the editors can show it.
const namableAcrossOrganisations = async <Candidate extends { id: string; ownerUserId: string }>(
  ctx: Caller,
  flowId: string,
  candidates: Candidate[],
): Promise<Array<Candidate & { otherOrganisation: boolean }>> => {
  const source = await ctx.container.repos.flows.findById(flowId);
  if (source.error) throw toTrpcError(source.error);
  if (!source.data) return [];
  const organisations = await organisationsOfFlows(ctx.container, [source.data, ...candidates]);
  const own = organisations.get(flowId) ?? null;
  return candidates
    .map((candidate) => ({
      ...candidate,
      otherOrganisation: isAnotherOrganisation(own, organisations.get(candidate.id) ?? null),
    }))
    .filter(
      (candidate) =>
        canNameAcrossOrganisations({
          isAdmin: ctx.isAdmin,
          holdsPermission: ctx.permissions.has("flow:handoff_cross_org"),
          anotherOrganisation: candidate.otherOrganisation,
        }).allowed,
    );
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
      const candidates = await namableAcrossOrganisations(
        ctx,
        input.flowId,
        flows.filter((flow) => flow.id !== input.flowId && flow.flowType === "guided"),
      );
      return candidates.map((flow) => ({
        id: flow.id,
        name: flow.name,
        acceptsThisFlow: acceptedSourceFlowIds(flow.acceptsHandoffsFrom).includes(input.flowId),
        otherOrganisation: flow.otherOrganisation,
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

  // The slots a target's published version declares, which a handoff step can fill.
  targetSlots: authenticatedProcedure
    .input(z.object({ flowId: z.string().guid() }))
    .query(async ({ ctx, input }) => {
      requireHandoffAuthor(ctx);
      const visible = (await discoverablePublishedFlows(ctx)).some((flow) => flow.id === input.flowId);
      const version = visible ? await ctx.container.repos.flowVersions.latestPublished(input.flowId) : null;
      if (version?.error) throw toTrpcError(version.error);
      if (!version?.data) throw new TRPCError({ code: "NOT_FOUND", message: "That flow is not published." });
      return contributionSlotsOfSnapshot(version.data.snapshot);
    }),

  // The slots this flow declares, and the flows an author could name as sources.
  contributionSlots: authenticatedProcedure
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
        slots: flow.data?.contributionSlots ?? [],
        candidates: visible
          .filter((candidate) => candidate.id !== input.flowId && candidate.flowType === "guided")
          .map((candidate) => ({ id: candidate.id, name: candidate.name })),
      };
    }),

  setContributionSlots: authenticatedProcedure
    .input(z.object({ flowId: z.string().guid(), slots: z.array(slotInput).max(20) }))
    .mutation(async ({ ctx, input }) => {
      requireHandoffAuthor(ctx);
      await requireFlowEditor(ctx, input.flowId);
      const result = await ctx.container.useCases.setContributionSlots.execute(input);
      if (result.error) throw toTrpcError(result.error);
      return { slots: result.data.contributionSlots ?? [] };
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
      const accepted = flow.data?.acceptsHandoffsFrom ?? [];
      const candidates = await namableAcrossOrganisations(
        ctx,
        input.flowId,
        visible.filter((candidate) => candidate.id !== input.flowId && candidate.flowType === "guided"),
      );
      return {
        sourceFlowIds: acceptedSourceFlowIds(accepted),
        caseAnalysisFlowIds: acceptedSourceFlowIds(accepted).filter((sourceFlowId) =>
          sourceAllowsCaseAnalysis(accepted, sourceFlowId),
        ),
        candidates: candidates.map((candidate) => ({
          id: candidate.id,
          name: candidate.name,
          otherOrganisation: candidate.otherOrganisation,
        })),
      };
    }),

  setAcceptance: authenticatedProcedure
    .input(
      z.object({
        flowId: z.string().guid(),
        sourceFlowIds: z.array(z.string().guid()).max(100),
        caseAnalysisFlowIds: z.array(z.string().guid()).max(100).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      requireHandoffAuthor(ctx);
      await requireFlowEditor(ctx, input.flowId);
      const otherOrganisation = await flowsInAnotherOrganisation(ctx.container, input.flowId, input.sourceFlowIds);
      const decision = canNameAcrossOrganisations({
        isAdmin: ctx.isAdmin,
        holdsPermission: ctx.permissions.has("flow:handoff_cross_org"),
        anotherOrganisation: otherOrganisation.size > 0,
      });
      if (!decision.allowed) throw new TRPCError({ code: "FORBIDDEN", message: decision.reason });
      const result = await ctx.container.useCases.setHandoffAcceptance.execute(input);
      if (result.error) throw toTrpcError(result.error);
      return { sourceFlowIds: acceptedSourceFlowIds(result.data.acceptsHandoffsFrom) };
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

  // Which contribution slots a handoff-started session has had filled, derived
  // from the case's handoff rows. Null when no slots apply to it.
  joinStatus: authenticatedProcedure
    .input(z.object({ sessionId: z.string().guid() }))
    .query(async ({ ctx, input }) => {
      const viewer = { userId: ctx.userId, canOverride: canOversee(ctx) };
      if (!(await canOpenSession(ctx.container, input.sessionId, viewer))) {
        throw new TRPCError({ code: "FORBIDDEN", message: "You do not have access to this session." });
      }
      const session = await ctx.container.repos.sessions.findById(input.sessionId);
      if (session.error) throw toTrpcError(session.error);
      const { data } = session;
      if (data?.origin !== "handoff" || !data.caseId || !data.flowVersionId) return null;

      const version = await ctx.container.repos.flowVersions.getById(data.flowVersionId);
      if (version.error) throw toTrpcError(version.error);
      const slots = version.data ? contributionSlotsOfSnapshot(version.data.snapshot) : [];
      if (slots.length === 0) return null;

      const [rows, schedules] = await Promise.all([
        ctx.container.repos.sessionHandoffs.listByCase(data.caseId),
        ctx.container.repos.schedules.listForSession(input.sessionId),
      ]);
      if (rows.error) throw toTrpcError(rows.error);
      if (schedules.error) throw toTrpcError(schedules.error);
      const statuses = slotStatusesOf(
        slots,
        rows.data.filter((handoff) => handoff.toSessionId === input.sessionId),
        expiredJoinSlots(schedules.data, new Date()),
      );
      return { released: joinStateOf(statuses).released, slots: statuses };
    }),
});
