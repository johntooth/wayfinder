import {
  activeSeparationRules,
  domainError,
  evaluateSeparationOfDuties,
  ok,
  separationOfDutiesOf,
  type ApprovalNodeConfig,
  type DomainError,
  type EarlierApprover,
  type IApprovalRepository,
  type IFlowNodeRepository,
  type ISessionParticipantRepository,
  type ISessionRepository,
  type IUserRepository,
  type Result,
  type SeparationIdentity,
  type SeparationRule,
  type SeparationViolation,
} from "@wayfinder/domain";

export interface SeparationCheckInput {
  sessionId: string;
  flowId: string;
  nodeId: string;
  requestedByUserId: string;
  // Who would approve: an account, or an address that has none yet.
  candidate: SeparationIdentity;
}

export interface SeparationCheckResult {
  // The rules the step has switched on; empty means the step sets none.
  rules: SeparationRule[];
  violations: SeparationViolation[];
  // A test run routes the approval to its author, so the rules would only ever
  // refuse the person testing; they are skipped and the caller says so.
  skippedForTestRun: boolean;
}

const NO_RULES: SeparationCheckResult = { rules: [], violations: [], skippedForTestRun: false };

// Decides whether a person may approve a step under the rules its designer set
// (ADR-078 §1, §2). Used wherever an approver is chosen or a decision is made,
// so every route to an approval is held to the same rules.
export class SeparationOfDutiesCheck {
  constructor(
    private readonly flowNodes: Pick<IFlowNodeRepository, "findById" | "listByFlow">,
    private readonly sessions: Pick<ISessionRepository, "findById">,
    private readonly approvals: Pick<IApprovalRepository, "listBySession">,
    private readonly participants: Pick<ISessionParticipantRepository, "listBySession">,
    private readonly users: Pick<IUserRepository, "findById">,
  ) {}

  static refusalOf(result: SeparationCheckResult): DomainError | null {
    if (result.violations.length === 0) return null;
    return domainError("SEPARATION_OF_DUTIES", result.violations.map((violation) => violation.message).join(" "));
  }

  async check(input: SeparationCheckInput): Promise<Result<SeparationCheckResult>> {
    const node = await this.flowNodes.findById(input.nodeId);
    if (node.error) return node;
    if (!node.data) return ok(NO_RULES);
    const config = separationOfDutiesOf(node.data.config as unknown as ApprovalNodeConfig);
    const rules = activeSeparationRules(config);
    if (rules.length === 0) return ok(NO_RULES);

    const session = await this.sessions.findById(input.sessionId);
    if (session.error) return session;
    if (!session.data) return ok({ rules, violations: [], skippedForTestRun: false });
    if ((session.data.mode ?? "live") === "test") return ok({ rules, violations: [], skippedForTestRun: true });

    const participantRows = await this.participants.listBySession(input.sessionId);
    if (participantRows.error) return participantRows;
    const earlierApprovers = await this.earlierApproversOf(input, config?.distinctFromNodes ?? []);
    if (earlierApprovers.error) return earlierApprovers;

    const participantIds = [session.data.userId, ...participantRows.data.map((participant) => participant.userId)];
    const violations = evaluateSeparationOfDuties(config, {
      candidate: await this.withKnownEmail(input.candidate),
      requester: await this.identityOf(input.requestedByUserId),
      participants: await Promise.all(participantIds.map((userId) => this.identityOf(userId))),
      earlierApprovers: earlierApprovers.data,
    });
    return ok({ rules, violations, skippedForTestRun: false });
  }

  private async earlierApproversOf(
    input: SeparationCheckInput,
    namedNodeIds: string[],
  ): Promise<Result<EarlierApprover[]>> {
    if (namedNodeIds.length === 0) return ok([]);
    const approvals = await this.approvals.listBySession(input.sessionId);
    if (approvals.error) return approvals;
    const nodes = await this.flowNodes.listByFlow(input.flowId);
    if (nodes.error) return nodes;

    const decided = approvals.data.filter(
      (approval) => namedNodeIds.includes(approval.nodeId) && approval.decidedByUserId !== null,
    );
    return ok(
      await Promise.all(
        decided.map(async (approval): Promise<EarlierApprover> => ({
          nodeId: approval.nodeId,
          nodeName: nodes.data.find((node) => node.id === approval.nodeId)?.name ?? "an earlier approval",
          ...(await this.identityOf(approval.decidedByUserId)),
        })),
      ),
    );
  }

  private async identityOf(userId: string | null): Promise<SeparationIdentity> {
    if (!userId) return { userId: null, email: null };
    const found = await this.users.findById(userId);
    return { userId, email: found.error || !found.data ? null : found.data.email };
  }

  // A candidate named by account is matched by that account and its address; one
  // named only by address is matched by the address alone.
  private async withKnownEmail(candidate: SeparationIdentity): Promise<SeparationIdentity> {
    if (candidate.email !== null || candidate.userId === null) return candidate;
    return this.identityOf(candidate.userId);
  }
}
