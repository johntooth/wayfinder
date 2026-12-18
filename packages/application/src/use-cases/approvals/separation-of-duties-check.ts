import {
  activeSeparationRules,
  domainError,
  evaluateSeparationOfDuties,
  ok,
  separationOfDutiesOf,
  type ApprovalNodeConfig,
  type DomainError,
  type CaseApprover,
  type EarlierApprover,
  type FlowNode,
  type IApprovalRepository,
  type IFlowRepository,
  type ISessionHandoffRepository,
  type ISessionParticipantRepository,
  type ISessionRepository,
  type IUserRepository,
  type Result,
  type SeparationIdentity,
  type SeparationRule,
  type SeparationViolation,
} from "@wayfinder/domain";
import { resolveSessionGraph, type SessionGraphDependencies } from "../../services/resolve-session-graph";

// What the case rule reads: the handoffs that tie a case's sessions together, and
// the flows those sessions run, to name the contribution a clash is with.
export interface CaseSeparationSources {
  handoffs: Pick<ISessionHandoffRepository, "listByCase">;
  flows: Pick<IFlowRepository, "findById">;
}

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
    // The rules come from the graph the session runs on, so editing the draft
    // never loosens them for a session already pinned to a version (ADR-015).
    private readonly graph: SessionGraphDependencies,
    private readonly sessions: Pick<ISessionRepository, "findById">,
    private readonly approvals: Pick<IApprovalRepository, "listBySession">,
    private readonly participants: Pick<ISessionParticipantRepository, "listBySession">,
    private readonly users: Pick<IUserRepository, "findById">,
    private readonly caseSources: CaseSeparationSources,
  ) {}

  static refusalOf(result: SeparationCheckResult): DomainError | null {
    if (result.violations.length === 0) return null;
    return domainError("SEPARATION_OF_DUTIES", result.violations.map((violation) => violation.message).join(" "));
  }

  async check(input: SeparationCheckInput): Promise<Result<SeparationCheckResult>> {
    const session = await this.sessions.findById(input.sessionId);
    if (session.error) return session;
    if (!session.data) return ok(NO_RULES);

    const graph = await resolveSessionGraph(session.data, this.graph);
    if (graph.error) return graph;
    const node = graph.data.nodes.find((candidate) => candidate.id === input.nodeId);
    if (!node) return ok(NO_RULES);
    const config = separationOfDutiesOf(node.config as unknown as ApprovalNodeConfig);
    const rules = activeSeparationRules(config);
    if (rules.length === 0) return ok(NO_RULES);
    if ((session.data.mode ?? "live") === "test") return ok({ rules, violations: [], skippedForTestRun: true });

    const participantRows = await this.participants.listBySession(input.sessionId);
    if (participantRows.error) return participantRows;
    const earlierApprovers = await this.earlierApproversOf(input, config?.distinctFromNodes ?? [], graph.data.nodes);
    if (earlierApprovers.error) return earlierApprovers;

    const caseApprovers = await this.caseApproversOf(session.data, rules.includes("distinctInCase"));
    if (caseApprovers.error) return caseApprovers;

    const participantIds = [session.data.userId, ...participantRows.data.map((participant) => participant.userId)];
    const violations = evaluateSeparationOfDuties(config, {
      candidate: await this.withKnownEmail(input.candidate),
      requester: await this.identityOf(input.requestedByUserId),
      participants: await Promise.all(participantIds.map((userId) => this.identityOf(userId))),
      earlierApprovers: earlierApprovers.data,
      caseApprovers: caseApprovers.data,
    });
    return ok({ rules, violations, skippedForTestRun: false });
  }

  private async earlierApproversOf(
    input: SeparationCheckInput,
    namedNodeIds: string[],
    nodes: FlowNode[],
  ): Promise<Result<EarlierApprover[]>> {
    if (namedNodeIds.length === 0) return ok([]);
    const approvals = await this.approvals.listBySession(input.sessionId);
    if (approvals.error) return approvals;

    const decided = approvals.data.filter(
      (approval) => namedNodeIds.includes(approval.nodeId) && approval.decidedByUserId !== null,
    );
    return ok(
      await Promise.all(
        decided.map(async (approval): Promise<EarlierApprover> => ({
          nodeId: approval.nodeId,
          nodeName: nodes.find((node) => node.id === approval.nodeId)?.name ?? "an earlier approval",
          ...(await this.identityOf(approval.decidedByUserId)),
        })),
      ),
    );
  }

  // Who decided an approval in the other sessions of this session's case (ADR-076).
  // Read only when the rule is on, and empty outside a case.
  private async caseApproversOf(
    session: { id: string; caseId?: string | null },
    ruleIsOn: boolean,
  ): Promise<Result<CaseApprover[]>> {
    if (!ruleIsOn || !session.caseId) return ok([]);
    const rows = await this.caseSources.handoffs.listByCase(session.caseId);
    if (rows.error) return rows;
    const otherSessionIds = [
      ...new Set(rows.data.flatMap((row) => [row.fromSessionId, row.toSessionId]).filter((id): id is string => id !== null && id !== session.id)),
    ];

    const approvers: CaseApprover[] = [];
    for (const sessionId of otherSessionIds) {
      const other = await this.sessions.findById(sessionId);
      if (other.error) return other;
      const approvals = await this.approvals.listBySession(sessionId);
      if (approvals.error) return approvals;
      const decided = approvals.data.filter((approval) => approval.decidedByUserId !== null);
      if (!other.data || decided.length === 0) continue;

      const flow = await this.caseSources.flows.findById(other.data.flowId);
      if (flow.error) return flow;
      for (const approval of decided) {
        approvers.push({ sessionId, flowName: flow.data?.name ?? "another flow", ...(await this.identityOf(approval.decidedByUserId)) });
      }
    }
    return ok(approvers);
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
