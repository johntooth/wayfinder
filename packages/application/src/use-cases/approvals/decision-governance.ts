import {
  type Approval,
  type ApprovalNodeConfig,
  type IAuditLogger,
  type IAuthenticationTimeReader,
  type IExtractionRunRepository,
  type ISessionRepository,
  type Result,
  type SeparationIdentity,
  domainError,
  err,
  ok,
  recentSignInWindowOf,
  signInIsRecent,
} from "@wayfinder/domain";
import { resolveSessionGraph, type SessionGraphDependencies } from "../../services/resolve-session-graph";
import type { EvidenceCheckChange, ReverifyRunEvidence } from "../extraction/reverify-run-evidence";
import type { LoadDecisionLineage } from "./load-decision-lineage";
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

// The same, for an analyse run in another session of the case, reached through
// the decision's lineage (ADR-078 §3).
export interface LineageEvidenceRecheck extends Omit<EvidenceRecheck, "runId"> {
  sessionId: string;
  flowName: string;
  runId: string;
}

// The subject step is looked up in the graph the session runs on, so a draft that
// retypes or deletes it never skips the re-check for a pinned session (ADR-015).
export interface EvidenceRecheckDeps extends SessionGraphDependencies {
  sessions: Pick<ISessionRepository, "findById">;
  runs: Pick<IExtractionRunRepository, "findSessionRun">;
  reverify: Pick<ReverifyRunEvidence, "execute">;
}

export interface LineageEvidenceDeps {
  lineage: Pick<LoadDecisionLineage, "execute">;
  reverify: Pick<ReverifyRunEvidence, "execute">;
}

// The window is read from the graph the session runs on, so editing the draft
// never drops it for a session already pinned to a version (ADR-015).
export interface RecentSignInDeps extends SessionGraphDependencies {
  sessions: Pick<ISessionRepository, "findById">;
  reader: IAuthenticationTimeReader;
  now: () => Date;
}

// What a step's sign-in window means for one approver right now.
export interface SignInCheck {
  // Null when the step sets no window.
  windowMinutes: number | null;
  recent: boolean;
  // A test run routes the approval to its author, so the window is not applied.
  skippedForTestRun: boolean;
}

// The checks a decision makes beyond who is deciding: that the approver is not
// barred by the step's separation-of-duties rules, that the evidence an analysis
// rests on still holds, and that they signed in recently enough when the step
// asks for it. All optional wiring, so an install without them decides exactly
// as it did.
export class DecisionGovernance {
  constructor(
    private readonly separation: Pick<SeparationOfDutiesCheck, "check"> | undefined,
    private readonly auditLogger: IAuditLogger,
    private readonly evidence?: EvidenceRecheckDeps,
    private readonly recentSignIn?: RecentSignInDeps,
    private readonly lineageEvidence?: LineageEvidenceDeps,
  ) {}

  // Whether the approver's sign-in satisfies the step's window (ADR-078 §4).
  // Reads nothing when the step sets no window. A session whose sign-in time is
  // unknown, or cannot be read, is not recent: the check fails closed.
  async signIn(approval: Approval, authSessionId: string | null): Promise<Result<SignInCheck>> {
    const none: SignInCheck = { windowMinutes: null, recent: true, skippedForTestRun: false };
    if (!this.recentSignIn) return ok(none);
    const session = await this.recentSignIn.sessions.findById(approval.sessionId);
    if (session.error) return session;
    if (!session.data) return ok(none);
    const graph = await resolveSessionGraph(session.data, this.recentSignIn);
    if (graph.error) return graph;
    const node = graph.data.nodes.find((candidate) => candidate.id === approval.nodeId);
    const windowMinutes = node ? recentSignInWindowOf(node.config as unknown as ApprovalNodeConfig) : null;
    if (windowMinutes === null) return ok(none);

    if ((session.data.mode ?? "live") === "test") {
      return ok({ windowMinutes, recent: true, skippedForTestRun: true });
    }
    if (authSessionId === null) return ok({ windowMinutes, recent: false, skippedForTestRun: false });

    const signedInAt = await this.recentSignIn.reader.authenticatedAt(authSessionId);
    const recent = !signedInAt.error && signInIsRecent(windowMinutes, signedInAt.data, this.recentSignIn.now());
    return ok({ windowMinutes, recent, skippedForTestRun: false });
  }

  // The hard check at decision time. `satisfiedElsewhere` is a decision whose own
  // method re-authenticates the person: a certificate signature, which goes to
  // the signing provider, or an off-system nomination, which records a decision
  // made outside Wayfinder and so has no sign-in of the approver's to check.
  async requireRecentSignIn(
    approval: Approval,
    input: { authSessionId: string | null; actorId: string; satisfiedElsewhere?: boolean },
  ): Promise<Result<void>> {
    if (input.satisfiedElsewhere) return ok(undefined);
    const checked = await this.signIn(approval, input.authSessionId);
    if (checked.error) return checked;
    if (checked.data.recent || checked.data.windowMinutes === null) return ok(undefined);

    await this.auditLogger.log({
      actorId: input.actorId,
      action: "approval.reauth_required",
      resourceType: "approval",
      resourceId: approval.id,
      metadata: { windowMinutes: checked.data.windowMinutes },
    });
    return err(
      domainError(
        "REAUTH_REQUIRED",
        `This approval needs you to have signed in within the last ${checked.data.windowMinutes} minutes. Sign in again to continue.`,
      ),
    );
  }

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
    const session = await this.evidence.sessions.findById(approval.sessionId);
    if (session.error || !session.data) return null;
    const graph = await resolveSessionGraph(session.data, this.evidence);
    if (graph.error) return null;
    const subject = graph.data.nodes.find((candidate) => candidate.id === subjectNodeId);
    if (subject?.type !== "analyse") return null;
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

  // The analyse runs the decision reaches through its lineage, each re-checked,
  // except those in `alreadyChecked`. Like `recheckEvidence`, it never blocks a
  // decision: a lineage that cannot be read, or a run that cannot be re-checked,
  // is left out, and what is found is shown to the approver and kept in the audit
  // event.
  async recheckLineage(
    approval: Approval,
    actorId: string,
    alreadyChecked: readonly string[],
  ): Promise<LineageEvidenceRecheck[]> {
    if (!this.lineageEvidence) return [];
    const lineage = await this.lineageEvidence.lineage.execute({
      approval,
      decision: "approved",
      decidedByUserId: actorId,
      decidedAt: new Date(),
      signatureMethod: null,
    });
    if (lineage.error || !lineage.data) return [];

    const rechecks: LineageEvidenceRecheck[] = [];
    for (const run of lineage.data.analyseRuns) {
      if (alreadyChecked.includes(run.id)) continue;
      const result = await this.lineageEvidence.reverify.execute({ runId: run.id, actorId });
      if (result.error) continue;
      rechecks.push({
        sessionId: run.sessionId,
        flowName: lineage.data.sessions.find((session) => session.id === run.sessionId)?.flowName ?? "",
        runId: run.id,
        checked: result.data.checked,
        nowFailing: result.data.changes.filter((change) => change.to === "fails"),
        unreadableDocumentIds: result.data.unreadableDocumentIds,
      });
    }
    return rechecks;
  }
}
