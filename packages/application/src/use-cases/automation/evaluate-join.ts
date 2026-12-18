import {
  contributionSlotsOfSnapshot,
  contributionStepFields,
  err,
  joinStateOf,
  ok,
  slotStatusesOf,
  type FlowEdge,
  type FlowNode,
  type IAuditLogger,
  type IFlowVersionRepository,
  type ISessionHandoffRepository,
  type ISessionStepOutputRepository,
  type Result,
  type Session,
  type SlotStatus,
} from "@wayfinder/domain";

export interface EvaluateJoinDependencies {
  flowVersions: Pick<IFlowVersionRepository, "getById">;
  handoffs: Pick<ISessionHandoffRepository, "listByCase">;
  sessionStepOutputs: Pick<ISessionStepOutputRepository, "listBySession" | "create">;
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
    const alreadyReleased = outputs.data.some(
      (output) => output.nodeId === entry && output.fields.some((field) => field.key.startsWith("slot_")),
    );
    if (alreadyReleased) return ok({ held: false });

    const rows = await this.dependencies.handoffs.listByCase(session.caseId);
    if (rows.error) return err(rows.error);
    const statuses = slotStatusesOf(
      slots,
      rows.data.filter((handoff) => handoff.toSessionId === session.id),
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
    await this.dependencies.auditLogger.log({
      actorId: session.userId,
      action: "join.released",
      resourceType: "session",
      resourceId: session.id,
      metadata: {
        caseId: session.caseId,
        sessionId: session.id,
        filled: statuses.filter((status) => status.state !== "waiting").map((status) => status.key),
        missing: statuses.filter((status) => status.state === "missing").map((status) => status.key),
      },
    });
    return ok({ held: false });
  }

  // The step a session starts on: the one node nothing leads to. A graph with
  // several entries has no single first step to hold.
  private entryNodeId(graph: EvaluateJoinInput["graph"]): string | null {
    const targets = new Set(graph.edges.map((edge) => edge.toNodeId));
    const entries = graph.nodes.filter((node) => !targets.has(node.id));
    return entries.length === 1 ? entries[0]!.id : null;
  }
}
