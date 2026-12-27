import { describe, expect, it } from "vitest";
import { ok, type ExtractionRun } from "@wayfinder/domain";
import { DecisionGovernance } from "./decision-governance";
import {
  InMemoryApprovals,
  InMemoryFlowNodes,
  RecordingAuditLogger,
  StubSeparationCheck,
  approvalNode,
} from "./__fixtures__/approval-doubles";

const approval = async () => {
  const approvals = new InMemoryApprovals();
  const created = await approvals.create({
    sessionId: "session-1",
    flowId: "flow-1",
    nodeId: "node-appr",
    requestedByUserId: "requester",
    approverSource: "first_level_supervisor",
    approverUserId: "approver",
  });
  return created.data!;
};

const analyseNodes = () => {
  const nodes = new InMemoryFlowNodes();
  nodes.add(approvalNode({ id: "node-analyse", type: "analyse", name: "Review contracts", config: {} }));
  nodes.add(approvalNode({ id: "node-draft", type: "conversational", name: "Draft" }));
  return nodes;
};

const reverify = (result: { checked: number; changes: unknown[]; unreadableDocumentIds: string[] }) => {
  const calls: { runId: string; actorId: string | null }[] = [];
  return {
    calls,
    execute: async (input: { runId: string; actorId: string | null }) => {
      calls.push(input);
      return ok(result as never);
    },
  };
};

const runs = (run: Partial<ExtractionRun> | null) => ({
  findSessionRun: async () => ok(run as ExtractionRun | null),
});

describe("DecisionGovernance.separate", () => {
  it("lets a decision through when no rule bars the approver", async () => {
    const audit = new RecordingAuditLogger();
    const governance = new DecisionGovernance(new StubSeparationCheck(), audit);

    const result = await governance.separate(await approval(), { userId: "approver", email: null }, "approver");

    expect(result.error).toBeUndefined();
    expect(audit.entries).toEqual([]);
  });

  it("refuses with the stable code and audits the refusal naming the rule", async () => {
    const audit = new RecordingAuditLogger();
    const governance = new DecisionGovernance(new StubSeparationCheck({ userIds: ["approver"] }), audit);
    const pending = await approval();

    const result = await governance.separate(pending, { userId: "approver", email: null }, "approver");

    expect(result.error?.code).toBe("SEPARATION_OF_DUTIES");
    expect(audit.entries).toEqual([
      expect.objectContaining({
        actorId: "approver",
        action: "approval.separation_refused",
        resourceType: "approval",
        resourceId: pending.id,
        metadata: { rules: ["notRequester"], messages: ["The approver cannot be the person who raised this approval."] },
      }),
    ]);
  });

  it("decides as before when no check is wired", async () => {
    const governance = new DecisionGovernance(undefined, new RecordingAuditLogger());

    expect((await governance.separate(await approval(), { userId: "requester", email: null }, "requester")).error).toBeUndefined();
  });
});

describe("DecisionGovernance.recheckEvidence", () => {
  const evidenceFor = (checkResult = { checked: 4, changes: [], unreadableDocumentIds: [] as string[] }) => {
    const verifier = reverify(checkResult);
    const governance = new DecisionGovernance(undefined, new RecordingAuditLogger(), {
      flowNodes: analyseNodes(),
      runs: runs({ id: "run-1" }),
      reverify: verifier,
    });
    return { governance, verifier };
  };

  it("re-checks the run behind an analyse step's output before the decision", async () => {
    const { governance, verifier } = evidenceFor();

    const recheck = await governance.recheckEvidence(await approval(), "node-analyse", "approver");

    expect(verifier.calls).toEqual([{ runId: "run-1", actorId: "approver" }]);
    expect(recheck).toEqual({ runId: "run-1", checked: 4, nowFailing: [], unreadableDocumentIds: [] });
  });

  it("reports the quotes that no longer hold, and the documents it could not read", async () => {
    const failing = { recordId: "r1", fieldKey: "has_abn", documentId: "d1", from: "holds", to: "fails" };
    const recovered = { recordId: "r2", fieldKey: "has_abn", documentId: "d2", from: "fails", to: "holds" };
    const { governance } = evidenceFor({ checked: 5, changes: [failing, recovered], unreadableDocumentIds: ["d9"] });

    const recheck = await governance.recheckEvidence(await approval(), "node-analyse", "approver");

    expect(recheck).toEqual({ runId: "run-1", checked: 5, nowFailing: [failing], unreadableDocumentIds: ["d9"] });
  });

  it("re-checks nothing when the subject is not an analyse step", async () => {
    const { governance, verifier } = evidenceFor();

    expect(await governance.recheckEvidence(await approval(), "node-draft", "approver")).toBeNull();
    expect(await governance.recheckEvidence(await approval(), null, "approver")).toBeNull();
    expect(verifier.calls).toEqual([]);
  });

  it("re-checks nothing when the analyse step has not run", async () => {
    const governance = new DecisionGovernance(undefined, new RecordingAuditLogger(), {
      flowNodes: analyseNodes(),
      runs: runs(null),
      reverify: reverify({ checked: 0, changes: [], unreadableDocumentIds: [] }),
    });

    expect(await governance.recheckEvidence(await approval(), "node-analyse", "approver")).toBeNull();
  });

  it("re-checks nothing when evidence checking is not wired", async () => {
    const governance = new DecisionGovernance(undefined, new RecordingAuditLogger());

    expect(await governance.recheckEvidence(await approval(), "node-analyse", "approver")).toBeNull();
  });
});
