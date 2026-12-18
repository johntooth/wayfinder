import {
  domainError,
  err,
  ok,
  type IApprovalRepository,
  type IUserRepository,
  type Result,
} from "@wayfinder/domain";
import type { DecisionGovernance, EvidenceRecheck, LineageEvidenceRecheck, SignInCheck } from "./decision-governance";
import type { ResolveApprovalSubject } from "./resolve-approval-subject";
import type { SeparationCheckResult } from "./separation-of-duties-check";

export interface DecisionChecks {
  separation: SeparationCheckResult;
  signIn: SignInCheck;
  // Null when the subject is not an analyse step's output or could not be checked.
  evidence: EvidenceRecheck | null;
  // The analyse runs of the case's other sessions, reached through the lineage.
  lineageEvidence: LineageEvidenceRecheck[];
}

// What the approver is told before they confirm (ADR-078 §2, §3): whether the
// step's rules bar them, and which quotes in an analysis no longer hold. The
// decision itself checks both again, so this only lets the modal say so first.
export class GetDecisionChecks {
  constructor(
    private readonly approvals: IApprovalRepository,
    private readonly governance: DecisionGovernance,
    private readonly approvalSubject: ResolveApprovalSubject,
    private readonly users: IUserRepository,
  ) {}

  async execute(input: {
    approvalId: string;
    viewerUserId: string;
    // The session the viewer is signed in with, for a step's sign-in window.
    authSessionId?: string | null;
    isAdmin?: boolean;
  }): Promise<Result<DecisionChecks>> {
    const found = await this.approvals.findById(input.approvalId);
    if (found.error) return found;
    const approval = found.data;
    if (!approval) return err(domainError("NOT_FOUND", `Approval ${input.approvalId} not found.`));
    if (!input.isAdmin && !(await this.isAssignedApprover(approval, input.viewerUserId))) {
      return err(domainError("FORBIDDEN", "Only the approver can see these checks."));
    }

    const separation = await this.governance.checkSeparation(approval, { userId: input.viewerUserId, email: null });
    if (separation.error) return separation;

    const signIn = await this.governance.signIn(approval, input.authSessionId ?? null);
    if (signIn.error) return signIn;

    const subject = await this.approvalSubject.execute({ approvalId: approval.id });
    const subjectNodeId = subject.error ? null : subject.data.subjectNodeId;
    const evidence = await this.governance.recheckEvidence(approval, subjectNodeId, input.viewerUserId);
    const lineageEvidence = await this.governance.recheckLineage(approval, input.viewerUserId, evidence ? [evidence.runId] : []);
    return ok({ separation: separation.data, signIn: signIn.data, evidence, lineageEvidence });
  }

  private async isAssignedApprover(
    approval: { approverUserId: string | null; approverEmail: string | null },
    userId: string,
  ): Promise<boolean> {
    if (approval.approverUserId) return approval.approverUserId === userId;
    if (!approval.approverEmail) return false;
    const found = await this.users.findById(userId);
    return !found.error && found.data !== null && found.data.email.toLowerCase() === approval.approverEmail.toLowerCase();
  }
}
