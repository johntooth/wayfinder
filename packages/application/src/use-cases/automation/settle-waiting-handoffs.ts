import {
  canonicalJson,
  contributionFieldKey,
  contributionOutcomeOfSession,
  err,
  latestDecisionOf,
  ok,
  type ContributionResult,
  type FlowNode,
  type IApprovalRepository,
  type IAuditLogger,
  type IFlowRepository,
  type ISessionHandoffRepository,
  type ISessionRepository,
  type ISessionStepOutputRepository,
  type Result,
  type Session,
  type SessionHandoff,
  type SessionStepOutput,
  type Sha256Hex,
  type StepOutputField,
} from "@wayfinder/domain";

export interface SettleWaitingHandoffsDependencies {
  handoffs: Pick<ISessionHandoffRepository, "listBySourceNode" | "update">;
  sessions: Pick<ISessionRepository, "findById">;
  approvals: Pick<IApprovalRepository, "listBySession">;
  flows: Pick<IFlowRepository, "findById">;
  sessionStepOutputs: Pick<ISessionStepOutputRepository, "create">;
  auditLogger: IAuditLogger;
  sha256Hex: Sha256Hex;
}

export interface SettleWaitingHandoffsInput {
  session: Session;
  node: FlowNode;
  priorStepOutputs: SessionStepOutput[];
}

export interface SettleWaitingHandoffsOutput {
  // Every flow this step waits on has reported.
  released: boolean;
  waiting: number;
}

const stateOf = (handoff: SessionHandoff): string =>
  typeof handoff.result?.status === "string" ? (handoff.result.status as string) : "waiting";

// The wait half of the join (ADR-076 §2): a step that waits on the flows it
// handed off to finds out which have finished, records each outcome on its
// handoff row, and releases once every one has reported. The state lives in the
// handoff rows; this only fills in what the target sessions have since decided.
export class SettleWaitingHandoffs {
  constructor(private readonly dependencies: SettleWaitingHandoffsDependencies) {}

  async execute(input: SettleWaitingHandoffsInput): Promise<Result<SettleWaitingHandoffsOutput>> {
    const rows = await this.dependencies.handoffs.listBySourceNode(input.session.id, input.node.id);
    if (rows.error) return err(rows.error);
    const waited = rows.data.filter(
      (handoff) => handoff.mode === "wait" && handoff.status !== "failed" && handoff.status !== "superseded",
    );

    for (const handoff of waited) {
      if (handoff.result || !handoff.toSessionId) continue;
      const recorded = await this.recordOutcome(input.session, handoff);
      if (recorded.error) return err(recorded.error);
    }

    const waiting = waited.filter((handoff) => stateOf(handoff) === "waiting").length;
    if (waiting > 0) return ok({ released: false, waiting });

    const released = await this.recordRelease(input, waited);
    if (released.error) return err(released.error);
    return ok({ released: true, waiting: 0 });
  }

  private async recordOutcome(source: Session, handoff: SessionHandoff): Promise<Result<true>> {
    const target = await this.dependencies.sessions.findById(handoff.toSessionId as string);
    if (target.error) return err(target.error);
    if (!target.data) return ok(true);
    const approvals = await this.dependencies.approvals.listBySession(target.data.id);
    if (approvals.error) return err(approvals.error);

    const outcome = contributionOutcomeOfSession({
      status: target.data.status,
      hasRunError: Boolean(target.data.runError),
      latestDecision: latestDecisionOf(approvals.data),
    });
    if (!outcome) return ok(true);

    const result: Record<string, unknown> = { ...outcome };
    const updated = await this.dependencies.handoffs.update(handoff.id, {
      status: "completed",
      result,
      resultSha256: this.dependencies.sha256Hex(canonicalJson(result)),
    });
    if (updated.error) return err(updated.error);
    Object.assign(handoff, updated.data);
    await this.audit("contribution.received", source, handoff, { status: outcome.status });
    return ok(true);
  }

  // Written once, on the first call that finds every target reported. The output
  // keeps what the step recorded when it handed off, because a step's later
  // reads see only its newest output.
  private async recordRelease(
    input: SettleWaitingHandoffsInput,
    waited: SessionHandoff[],
  ): Promise<Result<true>> {
    const own = input.priorStepOutputs
      .filter((output) => output.nodeId === input.node.id)
      .sort((first, second) => second.createdAt.getTime() - first.createdAt.getTime());
    if (own[0]?.fields.some((field) => field.key.startsWith("slot_"))) return ok(true);
    if (waited.length === 0) return ok(true);

    const slotFields: StepOutputField[] = [];
    for (const handoff of waited) {
      const flow = await this.dependencies.flows.findById(handoff.toFlowId);
      if (flow.error) return err(flow.error);
      const label = flow.data?.name ?? handoff.toFlowId;
      const result = handoff.result as unknown as ContributionResult;
      slotFields.push(
        { key: contributionFieldKey(handoff.toFlowId, "status"), label: `${label} status`, type: "text", value: result.status },
        {
          key: contributionFieldKey(handoff.toFlowId, "decided_by"),
          label: `${label} decided by`,
          type: "text",
          value: result.decidedByUserId ?? "",
        },
      );
    }

    const output = await this.dependencies.sessionStepOutputs.create({
      sessionId: input.session.id,
      flowId: input.session.flowId,
      nodeId: input.node.id,
      fields: [...(own[0]?.fields ?? []), ...slotFields],
    });
    if (output.error) return err(output.error);

    await this.dependencies.auditLogger.log({
      actorId: input.session.userId,
      action: "join.released",
      resourceType: "handoff",
      resourceId: waited[0]!.id,
      metadata: {
        caseId: waited[0]!.caseId,
        sessionId: input.session.id,
        nodeId: input.node.id,
        filled: waited.map((handoff) => handoff.toFlowId),
        missing: [],
      },
    });
    return ok(true);
  }

  private async audit(
    action: string,
    source: Session,
    handoff: SessionHandoff,
    extra: Record<string, unknown>,
  ): Promise<void> {
    await this.dependencies.auditLogger.log({
      actorId: source.userId,
      action,
      resourceType: "handoff",
      resourceId: handoff.id,
      metadata: {
        caseId: handoff.caseId,
        handoffId: handoff.id,
        fromSessionId: handoff.fromSessionId,
        toSessionId: handoff.toSessionId,
        slot: handoff.slot,
        ...extra,
      },
    });
  }
}
