import { describe, expect, it } from "vitest";
import { ok } from "@wayfinder/domain";
import { DecisionGovernance } from "./decision-governance";
import { GetDecisionChecks } from "./get-decision-checks";
import { ResolveApprovalSubject } from "./resolve-approval-subject";
import {
  InMemoryApprovals,
  InMemoryFlowNodes,
  InMemoryMessages,
  InMemorySessions,
  InMemoryStepOutputs,
  InMemoryUsers,
  RecordingAuditLogger,
  StubSeparationCheck,
  approvalNode,
  session,
  user,
  InMemoryFlowEdges,
  unversioned,
} from "./__fixtures__/approval-doubles";

const seed = async (options: { barred?: string[]; failing?: boolean; assignedEmail?: string; window?: number; signedInMinutesAgo?: number; lineageFailing?: boolean } = {}) => {
  const approvals = new InMemoryApprovals();
  const nodes = new InMemoryFlowNodes();
  nodes.add(approvalNode({ id: "node-appr", config: { approverSource: "first_level_supervisor", approvalSubject: { kind: "step", nodeId: "node-analyse" }, ...(options.window ? { requireRecentSignIn: options.window } : {}) } }));
  nodes.add(approvalNode({ id: "node-analyse", type: "analyse", name: "Review contracts", config: {} }));
  const stepOutputs = new InMemoryStepOutputs();
  await stepOutputs.create({ sessionId: "session-1", flowId: "flow-1", nodeId: "node-analyse", fields: [{ key: "documents_analysed", label: "Documents analysed", type: "number", value: "3" }] });
  const users = new InMemoryUsers();
  users.add(user("approver", "approver@corp.test"));
  users.add(user("stranger", "stranger@corp.test"));
  const failing = { recordId: "r1", fieldKey: "has_abn", documentId: "d1", from: "holds", to: "fails" };
  const now = new Date("2026-12-17T10:00:00Z");
  const sessions = new InMemorySessions();
  sessions.add(session());
  const governance = new DecisionGovernance(
    new StubSeparationCheck({ userIds: options.barred ?? [] }),
    new RecordingAuditLogger(),
    {
      flowNodes: nodes,
      flowEdges: new InMemoryFlowEdges(),
      flowVersions: unversioned,
      sessions,
      runs: { findSessionRun: async () => ok({ id: "run-1" } as never) },
      reverify: { execute: async () => ok({ checked: 3, changes: options.failing ? [failing] : [], unreadableDocumentIds: [] } as never) },
    },
    {
      flowNodes: nodes,
      sessions,
      flowEdges: new InMemoryFlowEdges(),
      flowVersions: unversioned,
      now: () => now,
      reader: { authenticatedAt: async () => ok(new Date(now.getTime() - (options.signedInMinutesAgo ?? 1) * 60_000)) },
    },
    {
      lineage: {
        execute: async () =>
          ok({
            sessions: [{ id: "session-legal", flowName: "Legal review" }],
            analyseRuns: [
              { id: "run-1", sessionId: "session-1", nodeId: "node-analyse", model: null },
              { id: "run-legal", sessionId: "session-legal", nodeId: "node-analyse", model: null },
            ],
          } as never),
      },
      reverify: {
        execute: async (input: { runId: string }) =>
          ok({ checked: 3, changes: input.runId === "run-legal" && options.lineageFailing ? [failing] : [], unreadableDocumentIds: [] } as never),
      },
    },
  );
  const created = await approvals.create({
    sessionId: "session-1",
    flowId: "flow-1",
    nodeId: "node-appr",
    requestedByUserId: "requester",
    approverSource: "first_level_supervisor",
    ...(options.assignedEmail ? { approverEmail: options.assignedEmail } : { approverUserId: "approver" }),
  });
  const sut = new GetDecisionChecks(
    approvals,
    governance,
    new ResolveApprovalSubject(approvals, nodes, stepOutputs, new InMemoryMessages()),
    users,
  );
  return { sut, approvalId: created.data!.id };
};

describe("GetDecisionChecks — recent sign-in", () => {
  it("tells an approver with a stale sign-in so before they try to decide", async () => {
    const { sut, approvalId } = await seed({ window: 15, signedInMinutesAgo: 90 });

    const result = await sut.execute({ approvalId, viewerUserId: "approver", authSessionId: "auth-1" });

    expect(result.data!.signIn).toEqual({ windowMinutes: 15, recent: false, skippedForTestRun: false });
  });

  it("tells an approver with a recent sign-in that they are fine", async () => {
    const { sut, approvalId } = await seed({ window: 15, signedInMinutesAgo: 2 });

    const result = await sut.execute({ approvalId, viewerUserId: "approver", authSessionId: "auth-1" });

    expect(result.data!.signIn).toEqual({ windowMinutes: 15, recent: true, skippedForTestRun: false });
  });

  it("reports no window for a step that sets none", async () => {
    const { sut, approvalId } = await seed();

    const result = await sut.execute({ approvalId, viewerUserId: "approver", authSessionId: "auth-1" });

    expect(result.data!.signIn.windowMinutes).toBeNull();
  });
});

describe("GetDecisionChecks — lineage", () => {
  it("lists each contributing session's re-checked evidence, leaving out the subject's own run", async () => {
    const { sut, approvalId } = await seed({ lineageFailing: true });

    const result = await sut.execute({ approvalId, viewerUserId: "approver" });

    expect(result.data!.lineageEvidence).toEqual([
      expect.objectContaining({
        sessionId: "session-legal",
        flowName: "Legal review",
        runId: "run-legal",
        nowFailing: [expect.objectContaining({ fieldKey: "has_abn" })],
      }),
    ]);
  });
});

describe("GetDecisionChecks", () => {
  it("tells the assigned approver the quotes that no longer hold before they decide", async () => {
    const { sut, approvalId } = await seed({ failing: true });

    const result = await sut.execute({ approvalId, viewerUserId: "approver" });

    expect(result.data!.evidence).toMatchObject({ runId: "run-1", checked: 3, nowFailing: [expect.objectContaining({ fieldKey: "has_abn" })] });
    expect(result.data!.separation).toEqual({ rules: ["notRequester"], violations: [], skippedForTestRun: false });
  });

  it("tells a barred approver which rule bars them", async () => {
    const { sut, approvalId } = await seed({ barred: ["approver"] });

    const result = await sut.execute({ approvalId, viewerUserId: "approver" });

    expect(result.data!.separation.violations.map((violation) => violation.rule)).toEqual(["notRequester"]);
  });

  it("answers an approver assigned only by address once their account's email matches", async () => {
    const { sut, approvalId } = await seed({ assignedEmail: "Approver@corp.test" });

    expect((await sut.execute({ approvalId, viewerUserId: "approver" })).error).toBeUndefined();
  });

  it("refuses anyone who is not the approver, unless they are an admin", async () => {
    const { sut, approvalId } = await seed();

    expect((await sut.execute({ approvalId, viewerUserId: "stranger" })).error?.code).toBe("FORBIDDEN");
    expect((await sut.execute({ approvalId, viewerUserId: "stranger", isAdmin: true })).error).toBeUndefined();
  });

  it("reports a missing approval", async () => {
    const { sut } = await seed();

    expect((await sut.execute({ approvalId: "nope", viewerUserId: "approver" })).error?.code).toBe("NOT_FOUND");
  });
});
