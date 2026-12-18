import {
  contributionSlotsOfSnapshot,
  contributionStepFields,
  err,
  expiredJoinSlots,
  JOIN_DEADLINE_PAYLOAD_KEY,
  joinDeadlineSchedule,
  joinStateOf,
  ok,
  slotStatusesOf,
  type ContributionSlot,
  type FlowEdge,
  type FlowNode,
  type IAuditLogger,
  type IClock,
  type IScheduleRepository,
  type IFlowVersionRepository,
  type ISessionHandoffRepository,
  type ISessionStepOutputRepository,
  type Result,
  type Session,
  type SessionSchedule,
  type SlotStatus,
} from "@wayfinder/domain";
import { computeNextFireAt } from "../scheduling/compute-next-fire";

export interface EvaluateJoinDependencies {
  flowVersions: Pick<IFlowVersionRepository, "getById">;
  handoffs: Pick<ISessionHandoffRepository, "listByCase">;
  sessionStepOutputs: Pick<ISessionStepOutputRepository, "listBySession" | "create">;
  schedules: Pick<IScheduleRepository, "create" | "listForSession" | "cancel">;
  clock: IClock;
  auditLogger: IAuditLogger;
}

export interface EvaluateJoinInput {
  session: Session;
  graph: { nodes: FlowNode[]; edges: FlowEdge[] };
}

export type EvaluateJoinOutput = { held: false } | { held: true; awaiting: SlotStatus[]; nodeId: string };

// The fan-in half of the join (ADR-076 §3). A session another flow's handoff
// started, on a flow that declares contribution slots, does not begin its first
// step until every required slot has reported. The state is derived from the
// case's handoff rows on every call, never stored; the one thing written is the
// record of what the join collected, which is also what marks it released.
export class EvaluateJoin {
  constructor(private readonly dependencies: EvaluateJoinDependencies) {}

  async execute(input: EvaluateJoinInput): Promise<Result<EvaluateJoinOutput>> {
    const { session } = input;
    if (session.origin !== "handoff" || !session.caseId || !session.flowVersionId) return ok({ held: false });

    const entry = this.entryNodeId(input.graph);
    if (!entry || session.currentNodeId !== entry) return ok({ held: false });

    const version = await this.dependencies.flowVersions.getById(session.flowVersionId);
    if (version.error) return err(version.error);
    const slots = version.data ? contributionSlotsOfSnapshot(version.data.snapshot) : [];
    if (slots.length === 0) return ok({ held: false });

    const outputs = await this.dependencies.sessionStepOutputs.listBySession(session.id);
    if (outputs.error) return err(outputs.error);
    const rows = await this.dependencies.handoffs.listByCase(session.caseId);
    if (rows.error) return err(rows.error);
    const toThisSession = rows.data.filter((handoff) => handoff.toSessionId === session.id);

    // A release stands until a change request replaces a contribution after it
    // (ADR-076 §6); then the session is held again until the new one arrives.
    const releasedAt = outputs.data
      .filter((output) => output.nodeId === entry && output.fields.some((field) => field.key.startsWith("slot_")))
      .reduce<Date | null>((latest, output) => (!latest || output.createdAt > latest ? output.createdAt : latest), null);
    const supersededSince = (releasedAt: Date) =>
      toThisSession.some((handoff) => handoff.status === "superseded" && handoff.updatedAt > releasedAt);
    if (releasedAt && !supersededSince(releasedAt)) return ok({ held: false });

    const scheduled = await this.deadlineSchedules(session, slots);
    if (scheduled.error) return err(scheduled.error);
    const statuses = slotStatusesOf(
      slots,
      toThisSession,
      expiredJoinSlots(scheduled.data, this.dependencies.clock.now()),
    );

    const join = joinStateOf(statuses);
    if (!join.released) return ok({ held: true, awaiting: join.awaiting, nodeId: entry });

    const written = await this.dependencies.sessionStepOutputs.create({
      sessionId: session.id,
      flowId: session.flowId,
      nodeId: entry,
      fields: contributionStepFields(statuses),
    });
    if (written.error) return err(written.error);
    for (const schedule of scheduled.data) {
      if (schedule.status === "active" && schedule.payload[JOIN_DEADLINE_PAYLOAD_KEY] !== undefined) {
        await this.dependencies.schedules.cancel(schedule.id);
      }
    }
    await this.dependencies.auditLogger.log({
      actorId: session.userId,
      action: "join.released",
      resourceType: "session",
      resourceId: session.id,
      metadata: {
        caseId: session.caseId,
        sessionId: session.id,
        filled: statuses.filter((status) => status.state !== "waiting" && status.state !== "missing").map((status) => status.key),
        missing: statuses.filter((status) => status.state === "missing").map((status) => status.key),
      },
    });
    return ok({ held: false });
  }

  // The scheduler wakes a held session when a slot's time runs out. One row per
  // slot with a deadline, made the first time the join looks at the session, so
  // `node_reached` counts from then.
  private async deadlineSchedules(session: Session, slots: ContributionSlot[]): Promise<Result<SessionSchedule[]>> {
    const timed = slots.filter((slot) => slot.deadline);
    const existing = await this.dependencies.schedules.listForSession(session.id);
    if (existing.error || timed.length === 0) return existing;

    const schedules = [...existing.data];
    const now = this.dependencies.clock.now();
    for (const slot of timed) {
      const wanted = joinDeadlineSchedule(slot);
      const present = schedules.some((schedule) => schedule.payload[JOIN_DEADLINE_PAYLOAD_KEY] === slot.key);
      if (!wanted || present) continue;
      const anchor = wanted.anchor === "flow_started" ? session.createdAt : now;
      const fireAt = computeNextFireAt({ kind: wanted.kind, spec: wanted.spec, anchor });
      if (fireAt.error) return err(fireAt.error);
      const created = await this.dependencies.schedules.create({
        sessionId: session.id,
        flowId: session.flowId,
        nodeId: session.currentNodeId as string,
        kind: wanted.kind,
        spec: wanted.spec,
        nextFireAt: fireAt.data,
        payload: wanted.payload,
      });
      if (created.error) return err(created.error);
      schedules.push(created.data);
    }
    return ok(schedules);
  }

  // The step a session starts on: the one node nothing leads to. A graph with
  // several entries has no single first step to hold.
  private entryNodeId(graph: EvaluateJoinInput["graph"]): string | null {
    const targets = new Set(graph.edges.map((edge) => edge.toNodeId));
    const entries = graph.nodes.filter((node) => !targets.has(node.id));
    return entries.length === 1 ? entries[0]!.id : null;
  }
}
