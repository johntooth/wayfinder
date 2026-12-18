import {
  err,
  nearestEditableNodeId,
  ok,
  type Approval,
  type FlowNodeType,
  type IFlowEdgeRepository,
  type IFlowNodeRepository,
  type ISessionHandoffRepository,
  type ISessionRepository,
  type ISessionStepOutputRepository,
  type Result,
  type Session,
  type TransactionalRepositories,
} from "@wayfinder/domain";

export interface SendChangesToContributionDependencies {
  handoffs: Pick<ISessionHandoffRepository, "listByCase" | "update">;
  sessions: Pick<ISessionRepository, "findById">;
  flowNodes: Pick<IFlowNodeRepository, "listByFlow">;
  flowEdges: Pick<IFlowEdgeRepository, "listByFlow">;
  sessionStepOutputs: Pick<ISessionStepOutputRepository, "listBySession">;
}

export type SendChangesOutput =
  | { sent: true; caseId: string; slot: string; contributorSessionId: string; endpointNodeId: string }
  | { sent: false; reason: string };

// The `contribution` kind of a change request (ADR-076 §6). The approval at an
// endpoint asked for changes to what one slot received, so the work goes back to
// the session that made it and this one waits on the slot again. A contribution
// that cannot be sent back is reported, not thrown: the decision still stands and
// the session is held, as it is for any other target that does not resolve.
//
// The two session moves run in the decision's transaction; the handoff row is
// superseded last, so a failure there rolls the moves back.
export class SendChangesToContribution {
  constructor(private readonly dependencies: SendChangesToContributionDependencies) {}

  async execute(input: {
    repositories: TransactionalRepositories;
    approval: Approval;
    session: Session;
    slot: string;
  }): Promise<Result<SendChangesOutput>> {
    const { session, slot } = input;
    const refuse = (reason: string) => ok<SendChangesOutput>({ sent: false, reason });
    if (!session.caseId) return refuse("This session is not part of a case, so there is no contribution to send back.");

    const rows = await this.dependencies.handoffs.listByCase(session.caseId);
    if (rows.error) return err(rows.error);
    const contribution = rows.data
      .filter(
        (handoff) =>
          handoff.toSessionId === session.id &&
          handoff.slot === slot &&
          handoff.status !== "superseded" &&
          handoff.status !== "failed",
      )
      .sort((first, second) => second.createdAt.getTime() - first.createdAt.getTime())[0];
    if (!contribution) return refuse(`The "${slot}" slot holds no contribution to send back.`);

    const contributor = await this.dependencies.sessions.findById(contribution.fromSessionId);
    if (contributor.error) return err(contributor.error);
    if (!contributor.data || !["complete", "active"].includes(contributor.data.status)) {
      return refuse(`The session that filled the "${slot}" slot has been closed, so it cannot be reopened.`);
    }

    const returnNodeId = await this.contributorReturnNode(contributor.data, contribution.fromNodeId);
    if (returnNodeId.error) return err(returnNodeId.error);
    if (!returnNodeId.data) return refuse(`The session that filled the "${slot}" slot has no step that can be changed.`);

    const entry = await this.entryNodeId(session);
    if (entry.error) return err(entry.error);
    if (!entry.data) return refuse("This flow has no single first step to wait at while the contribution is redone.");

    const reopened = await input.repositories.sessions.update(contributor.data.id, {
      status: "active",
      currentNodeId: returnNodeId.data,
      graphCheckpoint: { currentNodeId: returnNodeId.data, advancedFrom: contribution.fromNodeId },
    });
    if (reopened.error) return err(reopened.error);

    const waiting = await input.repositories.sessions.update(session.id, {
      currentNodeId: entry.data,
      graphCheckpoint: { currentNodeId: entry.data, advancedFrom: input.approval.nodeId },
    });
    if (waiting.error) return err(waiting.error);

    const superseded = await this.dependencies.handoffs.update(contribution.id, { status: "superseded" });
    if (superseded.error) return err(superseded.error);

    return ok({
      sent: true,
      caseId: session.caseId,
      slot,
      contributorSessionId: contributor.data.id,
      endpointNodeId: entry.data,
    });
  }

  private async contributorReturnNode(contributor: Session, handoffNodeId: string): Promise<Result<string | null>> {
    const [nodes, outputs] = await Promise.all([
      this.dependencies.flowNodes.listByFlow(contributor.flowId),
      this.dependencies.sessionStepOutputs.listBySession(contributor.id),
    ]);
    if (nodes.error) return err(nodes.error);
    if (outputs.error) return err(outputs.error);
    const nodeTypes = new Map<string, FlowNodeType>(nodes.data.map((node) => [node.id, node.type]));
    const steps = outputs.data.map((output) => ({ nodeId: output.nodeId, createdAt: output.createdAt }));
    return ok(nearestEditableNodeId(steps, nodeTypes, handoffNodeId));
  }

  // The step a handoff-started session begins on: the one nothing leads to.
  private async entryNodeId(session: Session): Promise<Result<string | null>> {
    const [nodes, edges] = await Promise.all([
      this.dependencies.flowNodes.listByFlow(session.flowId),
      this.dependencies.flowEdges.listByFlow(session.flowId),
    ]);
    if (nodes.error) return err(nodes.error);
    if (edges.error) return err(edges.error);
    const targets = new Set(edges.data.map((edge) => edge.toNodeId));
    const entries = nodes.data.filter((node) => !targets.has(node.id));
    return ok(entries.length === 1 ? entries[0]!.id : null);
  }
}
