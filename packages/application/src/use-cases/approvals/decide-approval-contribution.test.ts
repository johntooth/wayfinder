import { describe, expect, it } from "vitest";
import { ok, type FlowEdge, type SessionHandoff } from "@wayfinder/domain";
import { DecideApproval } from "./decide-approval";
import { SendChangesToContribution } from "./send-changes-to-contribution";
import {
  InMemoryApprovals,
  InMemoryFlowEdges,
  InMemoryFlowNodes,
  InMemorySessions,
  InMemoryStepOutputs,
  RecordingAuditLogger,
  approvalNode,
  session,
  unitOfWorkFor,
} from "./__fixtures__/approval-doubles";

// ADR-076 §6: an endpoint's approval can send changes back to the flow that
// filled one of its slots.
describe("DecideApproval — changes requested on a contribution", () => {
  const setup = async (target: unknown = { kind: "contribution", slot: "legal" }) => {
    const approvals = new InMemoryApprovals();
    const created = await approvals.create({
      sessionId: "session-1",
      flowId: "flow-1",
      nodeId: "node-appr",
      requestedByUserId: "operator-1",
      approverSource: "first_level_supervisor",
      approverUserId: "manager-1",
    });
    const sessions = new InMemorySessions();
    sessions.add(session({ caseId: "case-1", origin: "handoff" } as never));
    sessions.add(
      session({ id: "contributor", flowId: "flow-a", userId: "owner-a", status: "complete", currentNodeId: "send" }),
    );
    const nodes = new InMemoryFlowNodes();
    nodes.add(approvalNode({ id: "node-appr", config: { approverSource: "first_level_supervisor", changesRequestedTarget: target } as never }));
    nodes.add(approvalNode({ id: "intake", type: "conversational", name: "Intake" }));
    nodes.add(approvalNode({ id: "draft", flowId: "flow-a", type: "conversational", name: "Draft" }));
    nodes.add(approvalNode({ id: "send", flowId: "flow-a", type: "handoff", name: "Send" }));
    const edges = new InMemoryFlowEdges();
    edges.rows.push({ id: "e1", flowId: "flow-1", fromNodeId: "intake", toNodeId: "node-appr" } as FlowEdge);
    const stepOutputs = new InMemoryStepOutputs();
    await stepOutputs.create({ sessionId: "contributor", flowId: "flow-a", nodeId: "draft", fields: [] });

    const handoffUpdates: Array<{ id: string; patch: Record<string, unknown> }> = [];
    const contributions = new SendChangesToContribution({
      handoffs: {
        listByCase: async () =>
          ok([
            {
              id: "h1",
              caseId: "case-1",
              fromSessionId: "contributor",
              fromNodeId: "send",
              toSessionId: "session-1",
              slot: "legal",
              status: "completed",
              createdAt: new Date(),
            } as SessionHandoff,
          ]),
        update: async (id: string, patch: Record<string, unknown>) => {
          handoffUpdates.push({ id, patch });
          return ok({} as SessionHandoff);
        },
      },
      sessions,
      flowNodes: nodes,
      flowEdges: edges,
      sessionStepOutputs: stepOutputs,
    });
    const audit = new RecordingAuditLogger();
    const sut = new DecideApproval(
      unitOfWorkFor(approvals, sessions),
      approvals,
      sessions,
      edges,
      stepOutputs,
      audit,
      undefined,
      undefined,
      undefined,
      nodes,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      contributions,
    );
    return { sut, sessions, audit, handoffUpdates, approvalId: created.data!.id };
  };

  it("reopens the contributor, returns this session to its first step and supersedes the contribution", async () => {
    const { sut, sessions, handoffUpdates, approvalId } = await setup();

    const result = await sut.execute({ approvalId, decidedByUserId: "manager-1", decision: "changes_requested", comment: "Redo clause 4" });

    expect(result.data).toMatchObject({ advanced: true, newNodeId: "intake" });
    expect(sessions.rows.get("session-1")?.currentNodeId).toBe("intake");
    expect(sessions.rows.get("contributor")).toMatchObject({ status: "active", currentNodeId: "draft" });
    expect(handoffUpdates).toEqual([{ id: "h1", patch: { status: "superseded" } }]);
  });

  it("audits the change request against the contributing session", async () => {
    const { sut, audit, approvalId } = await setup();

    await sut.execute({ approvalId, decidedByUserId: "manager-1", decision: "changes_requested", comment: "Redo" });

    expect(audit.entries.find((entry) => entry.action === "contribution.change_requested")).toMatchObject({
      resourceId: "contributor",
      metadata: { caseId: "case-1", slot: "legal", contributorSessionId: "contributor", endpointSessionId: "session-1" },
    });
  });

  it("holds the session, with the reason, when the slot holds nothing to send back", async () => {
    const { sut, sessions, approvalId } = await setup({ kind: "contribution", slot: "finance" });

    const result = await sut.execute({ approvalId, decidedByUserId: "manager-1", decision: "changes_requested", comment: "Redo" });

    expect(result.data).toMatchObject({ advanced: false });
    expect(sessions.rows.get("session-1")?.currentNodeId).toBe("node-appr");
    expect(sessions.rows.get("contributor")?.status).toBe("complete");
  });
});
