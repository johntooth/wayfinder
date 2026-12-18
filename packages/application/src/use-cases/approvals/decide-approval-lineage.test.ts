import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { domainError, err, ok, type DecisionLineage, type Result } from "@wayfinder/domain";
import { DecideApproval } from "./decide-approval";
import type { DecidingApproval } from "./load-decision-lineage";
import { ResolveApprovalSubject } from "./resolve-approval-subject";
import {
  InMemoryApprovals,
  InMemoryFlowEdges,
  InMemoryFlowNodes,
  InMemoryMessages,
  InMemorySessions,
  InMemoryStepOutputs,
  InMemoryUsers,
  RecordingAuditLogger,
  approvalNode,
  session,
  unitOfWorkFor,
  user,
} from "./__fixtures__/approval-doubles";

const sha256Hex = (input: string): string => createHash("sha256").update(input, "utf8").digest("hex");

const lineage = { decidingSessionId: "session-1", sessions: [{ id: "session-1" }, { id: "upstream" }] } as unknown as DecisionLineage;

const seed = async (loadLineage: (deciding: DecidingApproval) => Promise<Result<DecisionLineage | null>>) => {
  const approvals = new InMemoryApprovals();
  const sessions = new InMemorySessions();
  sessions.add(session());
  const nodes = new InMemoryFlowNodes();
  nodes.add(approvalNode({ id: "node-appr", config: { approverSource: "first_level_supervisor" } }));
  const stepOutputs = new InMemoryStepOutputs();
  const users = new InMemoryUsers();
  users.add({ ...user("manager-1", "manager@corp.test"), name: "Jane Doe" });
  const messages = new InMemoryMessages();
  const created = await approvals.create({
    sessionId: "session-1",
    flowId: "flow-1",
    nodeId: "node-appr",
    requestedByUserId: "operator-1",
    approverSource: "first_level_supervisor",
    approverUserId: "manager-1",
  });
  const seen: DecidingApproval[] = [];
  const sut = new DecideApproval(
    unitOfWorkFor(approvals, sessions),
    approvals,
    sessions,
    new InMemoryFlowEdges(),
    stepOutputs,
    new RecordingAuditLogger(),
    undefined,
    messages,
    users,
    nodes,
    sha256Hex,
    new ResolveApprovalSubject(approvals, nodes, stepOutputs, messages),
    undefined,
    undefined,
    undefined,
    {
      execute: async (deciding) => {
        seen.push(deciding);
        return loadLineage(deciding);
      },
    },
  );
  return { sut, approvals, seen, approvalId: created.data!.id };
};

describe("DecideApproval — decision lineage", () => {
  it("freezes the lineage into the record, and names the decision it is being built for", async () => {
    const { sut, approvals, seen, approvalId } = await seed(async () => ok(lineage));

    const result = await sut.execute({ approvalId, decidedByUserId: "manager-1", decision: "approved" });

    expect(result.error).toBeUndefined();
    expect(approvals.rows.get(approvalId)!.recordSnapshot?.lineage).toEqual(lineage);
    expect(seen[0]).toMatchObject({ decision: "approved", decidedByUserId: "manager-1", approval: { id: approvalId } });
  });

  it("leaves the record without a lineage key when no handoff fed the session", async () => {
    const { sut, approvals, approvalId } = await seed(async () => ok(null));

    await sut.execute({ approvalId, decidedByUserId: "manager-1", decision: "approved" });

    expect(approvals.rows.get(approvalId)!.recordSnapshot).not.toHaveProperty("lineage");
  });

  it("refuses the decision, leaving it pending, when the lineage cannot be gathered", async () => {
    const { sut, approvals, approvalId } = await seed(async () => err(domainError("INFRA_FAILURE", "uploads down")));

    const result = await sut.execute({ approvalId, decidedByUserId: "manager-1", decision: "approved" });

    expect(result.error?.message).toBe("uploads down");
    expect(approvals.rows.get(approvalId)!.status).toBe("pending");
  });
});
