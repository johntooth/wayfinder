import {
  type Approval,
  type IAuditLogger,
  type IExtractionRunRepository,
  type IFlowNodeRepository,
  type Result,
  type SeparationIdentity,
  err,
  ok,
} from "@wayfinder/domain";
import type { EvidenceCheckChange, ReverifyRunEvidence } from "../extraction/reverify-run-evidence";
import { SeparationOfDutiesCheck, type SeparationCheckResult } from "./separation-of-duties-check";

// What a decision found when it looked at the evidence behind an analyse step's
// output again (ADR-078 §3, ADR-073 §4).
export interface EvidenceRecheck {
  runId: string;
  checked: number;
  // Quotes that held when the verdict was written and no longer do.
  nowFailing: EvidenceCheckChange[];
  // Documents that could not be read now; their quotes are neither held nor failed.
  unreadableDocumentIds: string[];
}

export interface EvidenceRecheckDeps {
  flowNodes: Pick<IFlowNodeRepository, "findById">;
  runs: Pick<IExtractionRunRepository, "findSessionRun">;
  reverify: Pick<ReverifyRunEvidence, "execute">;
}

// The two checks a decision makes beyond who is deciding: that the approver is
// not barred by the step's separation-of-duties rules, and that the evidence an
// analysis rests on still holds. Both are optional wiring, so an install without
// them decides exactly as it did.
export class DecisionGovernance {
  constructor(
    private readonly separation: Pick<SeparationOfDutiesCheck, "check"> | undefined,
    private readonly auditLogger: IAuditLogger,
    private readonly evidence?: EvidenceRecheckDeps,
  ) {}

  // What the rules say about this person, without refusing or auditing: for the
  // modal to show before a decision is attempted.
  async checkSeparation(approval: Approval, approver: SeparationIdentity): Promise<Result<SeparationCheckResult>> {
    if (!this.separation) return ok({ rules: [], violations: [], skippedForTestRun: false });
    return this.separation.check({
      sessionId: approval.sessionId,
      flowId: approval.flowId,
      nodeId: approval.nodeId,
      requestedByUserId: approval.requestedByUserId,
      candidate: approver,
    });
  }

  // The hard check. A refusal is audited so an attempt to approve against the
  // designer's rules leaves a trace of who tried and which rule stopped them.
  async separate(approval: Approval, approver: SeparationIdentity, actorId: string): Promise<Result<void>> {
    const checked = await this.checkSeparation(approval, approver);
    if (checked.error) return checked;
    const refusal = SeparationOfDutiesCheck.refusalOf(checked.data);
    if (!refusal) return ok(undefined);

    await this.auditLogger.log({
      actorId,
      action: "approval.separation_refused",
      resourceType: "approval",
      resourceId: approval.id,
      metadata: {
        rules: checked.data.violations.map((violation) => violation.rule),
        messages: checked.data.violations.map((violation) => violation.message),
      },
    });
    return err(refusal);
  }

  // Null when the subject is not an analyse step's output, the step has not run,
  // or the check cannot be made: a decision is never blocked by a re-check that
  // could not run. What it finds is shown to the approver and kept in the audit
  // event, not used to refuse.
  async recheckEvidence(
    approval: Approval,
    subjectNodeId: string | null,
    actorId: string,
  ): Promise<EvidenceRecheck | null> {
    if (!this.evidence || !subjectNodeId) return null;
    const node = await this.evidence.flowNodes.findById(subjectNodeId);
    if (node.error || node.data?.type !== "analyse") return null;
    const run = await this.evidence.runs.findSessionRun(approval.sessionId, subjectNodeId);
    if (run.error || !run.data) return null;

    const result = await this.evidence.reverify.execute({ runId: run.data.id, actorId });
    if (result.error) return null;
    return {
      runId: run.data.id,
      checked: result.data.checked,
      nowFailing: result.data.changes.filter((change) => change.to === "fails"),
      unreadableDocumentIds: result.data.unreadableDocumentIds,
    };
  }
}
