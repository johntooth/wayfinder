import {
  citationsForValue,
  isUnattendedOrigin,
  ok,
  type AutoNodeConfig,
  type FlowNode,
  type IFlowEdgeRepository,
  type IFlowNodeRepository,
  type ISessionRepository,
  type ISessionStepOutputRepository,
  type NodeExecutionOutput,
  type PendingExecutions,
  type Result,
  type Session,
  type SessionRunError,
  type StepOutputField,
  type ToolRecordCitation,
} from "@wayfinder/domain";
import { recordAutoStepOutcome, type AutoStepOutcomeMessages } from "./auto-step-outcome";
import { updatePendingExecutions, withoutEntry, type SessionExtras } from "./pending-executions";
import { coerceStructuredFields, coerceVerbatimFields } from "../document/structured-fields";
import type { ISessionCompleteNotifier } from "../notifications/notify-on-session-complete";
import type { ISessionStepCompleteNotifier } from "../notifications/notify-on-step-complete";
import type { IUnattendedIncidentNotifier, UnattendedIncident } from "../notifications/notify-unattended-incident";

export interface ApplyAutoNodeResultInput {
  sessionId: string;
  correlationId?: string;
  nodeId: string;
  status: NodeExecutionOutput["status"];
  data: Record<string, unknown>;
  message?: string;
  // Set by the MCP dispatch when the step ran a verbatim-only connection
  // (ADR-053 §5). The ordinary coercion trims, which is itself a
  // transformation, so the guarantee has to reach as far as the write.
  verbatim?: boolean;
  // The source records an MCP result pointed at (ADR-062 §6). Each captured
  // field carries only the records its own value draws on, so a document built
  // from the step can be traced back without a field claiming a source it never
  // used.
  citations?: ToolRecordCitation[];
}

const withCitations = (
  fields: StepOutputField[],
  citations: ToolRecordCitation[] | undefined,
): StepOutputField[] => {
  if (!citations || citations.length === 0) return fields;
  return fields.map((field) => {
    const relevant = citationsForValue(field.value, citations);
    return relevant.length > 0 ? { ...field, citations: relevant } : field;
  });
};

export interface ApplyAutoNodeResultOutput {
  applied: boolean;
  advanced: boolean;
}

// The session as the result left it, or null when another delivery of the same
// result got there first.
type Settled = { session: Session; advanced: boolean } | null;

const ignored: Result<ApplyAutoNodeResultOutput> = ok({ applied: false, advanced: false });

const stepNameOf = (node: FlowNode | null): string => node?.name || "a step";

// No target completes the session and one moves it on. An auto callback cannot
// make an AI branch choice, so a fork is left at the current node rather than
// guessed; an unattended run parks there for its owner, as the driver does, or
// the stalled-run sweep would run the finished step again.
const moveTo = (session: Session, nodeId: string, targets: string[]): SessionExtras => {
  if (targets.length === 0) return { status: "complete" };
  if (targets.length > 1) {
    const parks = isUnattendedOrigin(session.origin) && session.currentNodeId === nodeId;
    return parks ? { awaitingConfirmationNodeId: nodeId } : {};
  }
  const newNodeId = targets[0]!;
  return { currentNodeId: newNodeId, graphCheckpoint: { currentNodeId: newNodeId, advancedFrom: session.currentNodeId } };
};

export class ApplyAutoNodeResult {
  constructor(
    private readonly sessions: ISessionRepository,
    private readonly flowNodes: IFlowNodeRepository,
    private readonly flowEdges: IFlowEdgeRepository,
    private readonly sessionStepOutputs: ISessionStepOutputRepository,
    private readonly sessionCompleteNotifier?: ISessionCompleteNotifier,
    private readonly sessionStepCompleteNotifier?: ISessionStepCompleteNotifier,
    private readonly outcomeMessages?: AutoStepOutcomeMessages,
    private readonly incidents?: IUnattendedIncidentNotifier,
  ) {}

  async execute(input: ApplyAutoNodeResultInput): Promise<Result<ApplyAutoNodeResultOutput>> {
    const sessionResult = await this.sessions.findById(input.sessionId);
    if (sessionResult.error) return sessionResult;
    if (!sessionResult.data) return ignored;
    const session = sessionResult.data;

    const correlationId = this.resolveCorrelationId(session.pendingExecutions, input);
    if (!correlationId) return ignored;
    const request = session.pendingExecutions[correlationId]?.request;
    const nodeResult = await this.flowNodes.findById(input.nodeId);
    const node = nodeResult.error ? null : nodeResult.data;

    const applied = await this.applyResult(session, correlationId, input, node);
    if (applied.error || !applied.data.applied || !node || node.type !== "auto" || !this.outcomeMessages) return applied;
    await recordAutoStepOutcome(this.outcomeMessages, {
      sessionId: session.id,
      node,
      status: input.status === "completed" ? "completed" : "failed",
      data: input.data,
      message: input.message,
      request,
    });
    return applied;
  }

  private async applyResult(
    session: Session,
    correlationId: string,
    input: ApplyAutoNodeResultInput,
    node: FlowNode | null,
  ): Promise<Result<ApplyAutoNodeResultOutput>> {
    if (input.status !== "completed") return this.applyFailure(session, correlationId, input, node);

    const settled = await this.advance(session, input.nodeId, correlationId);
    if (settled.error) return settled;
    if (!settled.data) return ignored;

    if (node) await this.persistStepOutput(session.flowId, input, node);

    // The auto node's execution has succeeded, so the step is complete here
    // regardless of whether the session then advances or parks at a fork.
    // Fire-and-forget so a slow SMTP server can never stall the callback; the
    // notifiers record their own outcome in the outbox.
    void this.sessionStepCompleteNotifier
      ?.execute({ session, completedNodeId: input.nodeId })
      .catch(() => undefined);
    if (settled.data.session.status === "complete") {
      void this.sessionCompleteNotifier?.execute({ session: settled.data.session }).catch(() => undefined);
    }
    if (settled.data.session.awaitingConfirmationNodeId === input.nodeId) {
      this.alertOwner({ kind: "awaiting_person", session, stepName: stepNameOf(node), nodeId: input.nodeId });
    }
    return ok({ applied: true, advanced: settled.data.advanced });
  }

  // An unattended run has nobody watching, so its failure stops the run until it
  // is retried and tells the owner, as a step that fails inside the driver does
  // (ADR-065 §5). Left without a run error, the stalled-run sweep would take the
  // step for one nobody has run and dispatch it again on every pass.
  private async applyFailure(
    session: Session,
    correlationId: string,
    input: ApplyAutoNodeResultInput,
    node: FlowNode | null,
  ): Promise<Result<ApplyAutoNodeResultOutput>> {
    const stopsRun = isUnattendedOrigin(session.origin) && session.currentNodeId === input.nodeId;
    const runError: SessionRunError = {
      incidentId: globalThis.crypto.randomUUID(),
      nodeId: input.nodeId,
      code: "step_failed",
      message: input.message ?? "The step reported a failure.",
      at: new Date().toISOString(),
    };
    const cleared = await this.commit(session.id, correlationId, stopsRun ? { runError } : {});
    if (cleared.error) return cleared;
    if (!cleared.data) return ignored;
    if (!stopsRun) return ok({ applied: true, advanced: false });

    this.alertOwner({
      kind: "run_failed",
      session: cleared.data,
      stepName: stepNameOf(node),
      reason: runError.message,
      incidentId: runError.incidentId,
    });
    return ok({ applied: true, advanced: false });
  }

  private alertOwner(incident: UnattendedIncident): void {
    void this.incidents?.execute(incident).catch(() => undefined);
  }

  private commit(sessionId: string, correlationId: string, extras: SessionExtras = {}): Promise<Result<Session | null>> {
    return updatePendingExecutions(this.sessions, sessionId, withoutEntry(correlationId), extras);
  }

  private resolveCorrelationId(
    pending: PendingExecutions,
    input: ApplyAutoNodeResultInput,
  ): string | null {
    if (input.correlationId) {
      const entry = pending[input.correlationId];
      return entry && entry.nodeId === input.nodeId ? input.correlationId : null;
    }
    const match = Object.entries(pending).find(([, entry]) => entry.nodeId === input.nodeId);
    return match ? match[0] : null;
  }

  // Best-effort: a persist failure must not block the session from advancing,
  // mirroring the existing best-effort step-output capture in GenerateDocument.
  private async persistStepOutput(flowId: string, input: ApplyAutoNodeResultInput, node: FlowNode): Promise<void> {
    const config = node.config as unknown as AutoNodeConfig;
    const responseFields = config.responseFields ?? [];
    const fields = input.verbatim
      ? coerceVerbatimFields(responseFields, input.data)
      : coerceStructuredFields(responseFields, input.data);

    await this.sessionStepOutputs.create({
      sessionId: input.sessionId,
      flowId,
      nodeId: input.nodeId,
      messageId: null,
      fields: withCitations(fields, input.citations),
    });
  }

  private async advance(session: Session, nodeId: string, correlationId: string): Promise<Result<Settled>> {
    const edgesResult = await this.flowEdges.listByFlow(session.flowId);
    if (edgesResult.error) return edgesResult;

    const targets = edgesResult.data.filter((edge) => edge.fromNodeId === nodeId).map((edge) => edge.toNodeId);
    const updated = await this.commit(session.id, correlationId, moveTo(session, nodeId, targets));
    if (updated.error) return updated;
    return ok(updated.data && { session: updated.data, advanced: targets.length <= 1 });
  }
}
