import {
  canUserEditFlow,
  checkFlowReferences,
  describeReferenceIssues,
  domainError,
  err,
  flowEdgesFromSnapshot,
  flowNodesFromSnapshot,
  ok,
  type Flow,
  type FlowEdge,
  type FlowNode,
  type IFlowEdgeRepository,
  type IFlowNodeRepository,
  type IFlowRepository,
  type IFlowVersionRepository,
  type ISessionRepository,
  type Result,
  type Session,
  type SessionMode,
  type SessionOrigin,
  type SessionTriggerPayload,
  type TriggerInput,
} from "@wayfinder/domain";
import { loadHandoffTargets } from "../../services/load-handoff-targets";

export interface StartSessionInput {
  flowId: string;
  userId: string;
  // Omitted means "live" — every existing caller keeps today's behaviour.
  mode?: SessionMode;
  // Test runs only: the node to start on, so a mid-flow step can be exercised
  // directly. A live session always starts at the root.
  startNodeId?: string;
  isAdmin?: boolean;
  // Set only for a session a watch or webhook starts (ADR-064 §4).
  origin?: SessionOrigin;
  triggerSourceId?: string | null;
  triggerPayload?: SessionTriggerPayload | null;
  // Set only for a session a handoff starts (ADR-075 §1).
  caseId?: string | null;
}

interface ResolvedDefinition {
  nodes: FlowNode[];
  edges: FlowEdge[];
  pinnedVersionId: string | null;
  triggerInputs: TriggerInput[];
}

export class StartSession {
  constructor(
    private readonly sessions: ISessionRepository,
    private readonly flows: IFlowRepository,
    private readonly flowNodes: IFlowNodeRepository,
    private readonly flowEdges: IFlowEdgeRepository,
    private readonly flowVersions: IFlowVersionRepository,
  ) {}

  async execute(input: StartSessionInput): Promise<Result<Session>> {
    const mode = input.mode ?? "live";

    const flowResult = await this.flows.findById(input.flowId);
    if (flowResult.error) return flowResult;
    if (!flowResult.data) return err(domainError("NOT_FOUND", "Flow not found."));

    // The published-only guard is bypassed for a test run, and only for a caller
    // who could edit the flow anyway (ADR-048 §3). Testing a draft must not
    // become a route for an operator to reach unpublished work.
    if (mode === "test") {
      if (!canUserEditFlow(flowResult.data, input.userId, input.isAdmin ?? false)) {
        return err(domainError("FORBIDDEN", "You do not have permission to test this flow."));
      }
    } else if (flowResult.data.status !== "published") {
      return err(domainError("VALIDATION_FAILED", "Flow is not published."));
    }

    const resolved =
      mode === "test" ? await this.resolveLive(flowResult.data) : await this.resolvePinned(flowResult.data);
    if (resolved.error) return resolved;
    const { nodes, edges, pinnedVersionId, triggerInputs } = resolved.data;

    if (nodes.length === 0) {
      return err(domainError("VALIDATION_FAILED", "Flow has no nodes."));
    }

    // A version can outlive the rules it passed at publish, so a session that
    // has not started is refused here. One already running is only told, and
    // never halted (ADR-071 §2).
    const handoffTargets = await loadHandoffTargets(nodes, {
      flows: this.flows,
      flowVersions: this.flowVersions,
    });
    if (handoffTargets.error) return handoffTargets;
    const referenceIssues = checkFlowReferences(edges, nodes, { triggerInputs, handoffTargets: handoffTargets.data });
    if (referenceIssues.length > 0) {
      return err(
        domainError(
          "VALIDATION_FAILED",
          `This flow cannot be started because a step reads a value that cannot resolve: ${describeReferenceIssues(referenceIssues).join("; ")}.`,
        ),
      );
    }

    const firstNodeResult = this.resolveStartNode(nodes, edges, input.startNodeId);
    if (firstNodeResult.error) return firstNodeResult;

    return this.sessions.create({
      flowId: input.flowId,
      userId: input.userId,
      mode,
      currentNodeId: firstNodeResult.data.id,
      flowVersionId: pinnedVersionId,
      origin: input.origin,
      triggerSourceId: input.triggerSourceId ?? null,
      triggerPayload: input.triggerPayload ?? null,
      caseId: input.caseId ?? null,
    });
  }

  // A test run reads the working draft the author is editing. Pinning it to the
  // published snapshot would test the thing they already shipped, so
  // `flowVersionId` stays null and the runner falls through to the live rows.
  private async resolveLive(
    flow: Flow,
  ): Promise<Result<ResolvedDefinition>> {
    const [nodesResult, edgesResult] = await Promise.all([
      this.flowNodes.listByFlow(flow.id),
      this.flowEdges.listByFlow(flow.id),
    ]);
    if (nodesResult.error) return nodesResult;
    if (edgesResult.error) return edgesResult;
    return ok({
      nodes: nodesResult.data,
      edges: edgesResult.data,
      pinnedVersionId: null,
      triggerInputs: flow.triggerInputs ?? [],
    });
  }

  // Pin the chat to the latest published version. The runner then reads this
  // snapshot, so later edits/publishes/restores never move an in-progress chat.
  private async resolvePinned(
    flow: Flow,
  ): Promise<Result<ResolvedDefinition>> {
    const versionResult = await this.flowVersions.latestPublished(flow.id);
    if (versionResult.error) return versionResult;
    const pinnedVersion = versionResult.data;

    if (!pinnedVersion) {
      const live = await this.resolveLive(flow);
      return live;
    }

    return ok({
      nodes: flowNodesFromSnapshot(flow.id, pinnedVersion.snapshot, pinnedVersion.createdAt),
      edges: flowEdgesFromSnapshot(flow.id, pinnedVersion.snapshot, pinnedVersion.createdAt),
      pinnedVersionId: pinnedVersion.id,
      triggerInputs: pinnedVersion.snapshot.flow.triggerInputs ?? [],
    });
  }

  private resolveStartNode(
    nodes: FlowNode[],
    edges: FlowEdge[],
    startNodeId: string | undefined,
  ): Result<FlowNode> {
    if (startNodeId) {
      const requested = nodes.find((node) => node.id === startNodeId);
      if (!requested) {
        return err(domainError("VALIDATION_FAILED", "The step to start on is not in this flow."));
      }
      return ok(requested);
    }

    // Root node = node with no incoming edges
    const targetNodeIds = new Set(edges.map((edge) => edge.toNodeId));
    const rootNodes = nodes.filter((node) => !targetNodeIds.has(node.id));
    return ok(rootNodes[0] ?? nodes[0]!);
  }
}
