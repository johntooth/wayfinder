import {
  domainError,
  err,
  ok,
  type Approval,
  type DomainError,
  type IApprovalRepository,
  type IAuditLogger,
  type Result,
} from "@wayfinder/domain";
import type { IApprovalRequestedNotifier } from "../notifications/notify-on-approval-requested";
import { SeparationOfDutiesCheck } from "./separation-of-duties-check";

export interface ConfirmAndSendInput {
  approvalId: string;
  // Exactly one identity must be supplied. A confirmed account or a free-typed
  // email that has no account yet (it cannot act until one exists — ADR-018).
  approverUserId?: string | null;
  approverEmail?: string | null;
  isOverride: boolean;
  // The originator's note to this approver, carried into the request email and
  // shown alongside the request when they come to decide.
  requestMessage?: string | null;
}

// Persists the operator-confirmed (or overridden) approver and fires the
// request notification. Only the confirmed identity is ever sent.
export class ConfirmAndSend {
  constructor(
    private readonly approvals: IApprovalRepository,
    private readonly auditLogger: IAuditLogger,
    private readonly notifier?: IApprovalRequestedNotifier,
    // Optional so an install that has not wired it behaves as before: no rules
    // are enforced without it (ADR-078 §2).
    private readonly separation?: Pick<SeparationOfDutiesCheck, "check">,
  ) {}

  async execute(input: ConfirmAndSendInput): Promise<Result<Approval>> {
    if (!input.approverUserId && !input.approverEmail) {
      return err(domainError("VALIDATION_FAILED", "An approver must be chosen before sending."));
    }

    const found = await this.approvals.findById(input.approvalId);
    if (found.error) return found;
    if (!found.data) {
      return err(domainError("NOT_FOUND", `Approval ${input.approvalId} not found.`));
    }
    if (found.data.status !== "pending") {
      return err(domainError("VALIDATION_FAILED", "This approval has already been decided."));
    }

    const barred = await this.barredBySeparation(found.data, input);
    if (barred) return err(barred);

    const updated = await this.approvals.update(input.approvalId, {
      approverUserId: input.approverUserId ?? null,
      approverEmail: input.approverEmail ?? null,
      isOverride: input.isOverride,
      // Blank is not a message: storing "" would put an empty block in the
      // email and an empty panel in the approver's view.
      requestMessage: input.requestMessage?.trim() || null,
    });
    if (updated.error) return updated;

    await this.auditLogger.log({
      actorId: updated.data.requestedByUserId,
      action: "approval.requested",
      resourceType: "approval",
      resourceId: updated.data.id,
      metadata: {
        approverUserId: updated.data.approverUserId,
        approverEmail: updated.data.approverEmail,
        isOverride: updated.data.isOverride,
      },
    });

    // Fire-and-forget so a slow SMTP server can never stall the operator's turn;
    // the notifier records its own outcome in the outbox and never throws.
    void this.notifier?.execute({ approval: updated.data }).catch(() => undefined);

    return ok(updated.data);
  }

  private async barredBySeparation(approval: Approval, input: ConfirmAndSendInput): Promise<DomainError | null> {
    if (!this.separation) return null;
    const checked = await this.separation.check({
      sessionId: approval.sessionId,
      flowId: approval.flowId,
      nodeId: approval.nodeId,
      requestedByUserId: approval.requestedByUserId,
      candidate: { userId: input.approverUserId ?? null, email: input.approverUserId ? null : (input.approverEmail ?? null) },
    });
    return checked.error ? checked.error : SeparationOfDutiesCheck.refusalOf(checked.data);
  }
}
