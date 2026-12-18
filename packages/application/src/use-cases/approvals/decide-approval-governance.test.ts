import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { ok } from "@wayfinder/domain";
import { DecideApproval } from "./decide-approval";
import { DecisionGovernance } from "./decision-governance";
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
  StubSeparationCheck,
  approvalNode,
  session,
  unitOfWorkFor,
  user,
  unversioned,
} from "./__fixtures__/approval-doubles";

const sha256Hex = (input: string): string => createHash("sha256").update(input, "utf8").digest("hex");

const seed = async (options: {
  barred?: string[];
  subject?: "analyse" | "draft";
  reverify?: { checked: number; changes: unknown[]; unreadableDocumentIds: string[] };
  withGovernance?: boolean;
  window?: number;
  signedInMinutesAgo?: number;
  // Analyse runs in the case's other sessions, reached through the lineage.
  lineageRuns?: Array<{ id: string; sessionId: string }>;
}) => {
  const approvals = new InMemoryApprovals();
  const sessions = new InMemorySessions();
  sessions.add(session());
  const nodes = new InMemoryFlowNodes();
  nodes.add(
    approvalNode({
      id: "node-appr",
      config: {
        approverSource: "first_level_supervisor",
        approvalSubject: { kind: "step", nodeId: options.subject === "draft" ? "node-draft" : "node-analyse" },
        ...(options.window ? { requireRecentSignIn: options.window } : {}),
      },
    }),
  );
  nodes.add(approvalNode({ id: "node-analyse", type: "analyse", name: "Review contracts", config: {} }));
  nodes.add(approvalNode({ id: "node-draft", type: "conversational", name: "Draft" }));
  const stepOutputs = new InMemoryStepOutputs();
  await stepOutputs.create({ sessionId: "session-1", flowId: "flow-1", nodeId: "node-analyse", fields: [{ key: "documents_analysed", label: "Documents analysed", type: "number", value: "3" }] });
  await stepOutputs.create({ sessionId: "session-1", flowId: "flow-1", nodeId: "node-draft", fields: [{ key: "amount", label: "Amount", type: "text", value: "1" }] });
  const users = new InMemoryUsers();
  users.add({ ...user("manager-1", "manager@corp.test"), name: "Jane Doe" });
  const messages = new InMemoryMessages();
  const audit = new RecordingAuditLogger();
  const separation = new StubSeparationCheck({ userIds: options.barred ?? [] });
  const reverifyCalls: unknown[] = [];
  const now = new Date("2026-12-17T10:00:00Z");
  const governance = new DecisionGovernance(
    separation,
    audit,
    {
      flowNodes: nodes,
      flowEdges: new InMemoryFlowEdges(),
      flowVersions: unversioned,
      sessions,
      runs: { findSessionRun: async () => ok({ id: "run-1" } as never) },
      reverify: {
        execute: async (input) => {
          reverifyCalls.push(input);
          return ok((options.reverify ?? { checked: 2, changes: [], unreadableDocumentIds: [] }) as never);
        },
      },
    },
    {
      flowNodes: nodes,
      sessions,
      flowEdges: new InMemoryFlowEdges(),
      flowVersions: unversioned,
      now: () => now,
      reader: { authenticatedAt: async () => ok(new Date(now.getTime() - (options.signedInMinutesAgo ?? 1) * 60_000)) },
    },
    options.lineageRuns
      ? {
          lineage: {
            execute: async () =>
              ok({
                sessions: [{ id: "session-legal", flowName: "Legal review" }],
                analyseRuns: options.lineageRuns!.map((run) => ({ ...run, nodeId: "node-analyse", model: null })),
              } as never),
          },
          reverify: {
            execute: async (input: { runId: string; actorId: string | null }) => {
              reverifyCalls.push(input);
              return ok({ checked: 3, changes: [], unreadableDocumentIds: [] } as never);
            },
          },
        }
      : undefined,
  );
  const created = await approvals.create({
    sessionId: "session-1",
    flowId: "flow-1",
    nodeId: "node-appr",
    requestedByUserId: "operator-1",
    approverSource: "first_level_supervisor",
    approverUserId: "manager-1",
  });
  const sut = new DecideApproval(
    unitOfWorkFor(approvals, sessions),
    approvals,
    sessions,
    new InMemoryFlowEdges(),
    stepOutputs,
    audit,
    undefined,
    messages,
    users,
    nodes,
    sha256Hex,
    new ResolveApprovalSubject(approvals, nodes, stepOutputs, messages),
    undefined,
    undefined,
    options.withGovernance === false ? undefined : governance,
  );
  return { sut, approvals, audit, separation, reverifyCalls, approvalId: created.data!.id };
};

describe("DecideApproval — separation of duties", () => {
  it("refuses an approver the step's rules bar, and leaves the approval pending", async () => {
    const { sut, approvals, approvalId, audit } = await seed({ barred: ["manager-1"] });

    const result = await sut.execute({ approvalId, decidedByUserId: "manager-1", decision: "approved" });

    expect(result.error?.code).toBe("SEPARATION_OF_DUTIES");
    expect(approvals.rows.get(approvalId)!.status).toBe("pending");
    expect(audit.entries.map((entry) => entry.action)).toEqual(["approval.separation_refused"]);
  });

  it("applies to a rejection too, since the barred person may not decide at all", async () => {
    const { sut, approvalId } = await seed({ barred: ["manager-1"] });

    const result = await sut.execute({ approvalId, decidedByUserId: "manager-1", decision: "rejected" });

    expect(result.error?.code).toBe("SEPARATION_OF_DUTIES");
  });

  it("checks the assigned approver when someone else records an off-system approval", async () => {
    const { sut, separation, approvalId } = await seed({ barred: ["manager-1"] });

    const result = await sut.execute({
      approvalId,
      decidedByUserId: "operator-1",
      decision: "approved",
      offSystem: {
        nominatedByUserId: "operator-1",
        approvedOn: "2026-12-01",
        evidence: { filename: "memo.pdf", mimeType: "application/pdf", sizeBytes: 3, storagePath: "p" },
      },
    });

    expect(result.error?.code).toBe("SEPARATION_OF_DUTIES");
    expect(separation.checked[0]!.candidate).toEqual({ userId: "manager-1", email: null });
  });

  it("decides as before when the rules allow the approver", async () => {
    const { sut, approvals, approvalId } = await seed({ barred: ["someone-else"], subject: "draft" });

    const result = await sut.execute({ approvalId, decidedByUserId: "manager-1", decision: "approved" });

    expect(result.error).toBeUndefined();
    expect(approvals.rows.get(approvalId)!.status).toBe("approved");
  });

  it("decides as before when no governance is wired", async () => {
    const { sut, approvalId } = await seed({ barred: ["manager-1"], withGovernance: false, subject: "draft" });

    expect((await sut.execute({ approvalId, decidedByUserId: "manager-1", decision: "approved" })).error).toBeUndefined();
  });
});

describe("DecideApproval — evidence re-check", () => {
  it("re-checks an analyse step's evidence and records what it found in the decision's audit event", async () => {
    const failing = { recordId: "r1", fieldKey: "has_abn", documentId: "d1", from: "holds", to: "fails" };
    const { sut, audit, reverifyCalls, approvalId } = await seed({
      reverify: { checked: 6, changes: [failing], unreadableDocumentIds: [] },
    });

    const result = await sut.execute({ approvalId, decidedByUserId: "manager-1", decision: "approved" });

    expect(result.error).toBeUndefined();
    expect(reverifyCalls).toEqual([{ runId: "run-1", actorId: "manager-1" }]);
    const decided = audit.entries.find((entry) => entry.action === "approval.decided");
    expect(decided!.metadata).toMatchObject({
      evidenceRecheck: { runId: "run-1", checked: 6, nowFailing: [failing], unreadableDocumentIds: [] },
    });
  });

  it("still approves when the re-check finds failing quotes, because the approver was shown them", async () => {
    const failing = { recordId: "r1", fieldKey: "has_abn", documentId: "d1", from: "holds", to: "fails" };
    const { sut, approvals, approvalId } = await seed({ reverify: { checked: 1, changes: [failing], unreadableDocumentIds: [] } });

    await sut.execute({ approvalId, decidedByUserId: "manager-1", decision: "approved" });

    expect(approvals.rows.get(approvalId)!.status).toBe("approved");
  });

  it("does not re-check evidence for a rejection", async () => {
    const { sut, reverifyCalls, approvalId } = await seed({});

    await sut.execute({ approvalId, decidedByUserId: "manager-1", decision: "rejected" });

    expect(reverifyCalls).toEqual([]);
  });

  it("leaves the audit event without a re-check when the subject is not an analyse step", async () => {
    const { sut, audit, reverifyCalls, approvalId } = await seed({ subject: "draft" });

    await sut.execute({ approvalId, decidedByUserId: "manager-1", decision: "approved" });

    expect(reverifyCalls).toEqual([]);
    const decided = audit.entries.find((entry) => entry.action === "approval.decided");
    expect(decided!.metadata).not.toHaveProperty("evidenceRecheck");
  });
});

describe("DecideApproval — evidence re-check through lineage", () => {
  const lineageRuns = [{ id: "run-legal", sessionId: "session-legal" }];

  it("re-checks the runs of the contributing sessions and records them beside the subject's own", async () => {
    const { sut, audit, reverifyCalls, approvalId } = await seed({ lineageRuns });

    const result = await sut.execute({ approvalId, decidedByUserId: "manager-1", decision: "approved" });

    expect(result.error).toBeUndefined();
    expect(reverifyCalls).toEqual([
      { runId: "run-1", actorId: "manager-1" },
      { runId: "run-legal", actorId: "manager-1" },
    ]);
    const decided = audit.entries.find((entry) => entry.action === "approval.decided");
    expect(decided!.metadata).toMatchObject({
      evidenceRecheck: { runId: "run-1" },
      lineageEvidenceRecheck: [
        { sessionId: "session-legal", flowName: "Legal review", runId: "run-legal", checked: 3, nowFailing: [], unreadableDocumentIds: [] },
      ],
    });
  });

  it("does not re-check the subject's run a second time", async () => {
    const { sut, reverifyCalls, approvalId } = await seed({ lineageRuns: [{ id: "run-1", sessionId: "session-1" }, ...lineageRuns] });

    await sut.execute({ approvalId, decidedByUserId: "manager-1", decision: "approved" });

    expect(reverifyCalls.map((call) => (call as { runId: string }).runId)).toEqual(["run-1", "run-legal"]);
  });

  it("does not re-check lineage for a rejection", async () => {
    const { sut, reverifyCalls, approvalId } = await seed({ lineageRuns });

    await sut.execute({ approvalId, decidedByUserId: "manager-1", decision: "rejected" });

    expect(reverifyCalls).toEqual([]);
  });

  it("leaves the audit event without a lineage re-check when nothing is reached", async () => {
    const { sut, audit, approvalId } = await seed({});

    await sut.execute({ approvalId, decidedByUserId: "manager-1", decision: "approved" });

    expect(audit.entries.find((entry) => entry.action === "approval.decided")!.metadata).not.toHaveProperty("lineageEvidenceRecheck");
  });
});

describe("DecideApproval — recent sign-in", () => {
  const decide = (sut: DecideApproval, approvalId: string, extra: Record<string, unknown> = {}) =>
    sut.execute({ approvalId, decidedByUserId: "manager-1", decision: "approved", authSessionId: "auth-1", ...extra });

  it("decides as before when the step sets no window, however old the sign-in", async () => {
    const { sut, approvalId } = await seed({ subject: "draft", signedInMinutesAgo: 9000 });

    expect((await decide(sut, approvalId)).error).toBeUndefined();
  });

  it("refuses a decision from a sign-in older than the window, leaving the approval pending and the refusal audited", async () => {
    const { sut, approvals, audit, approvalId } = await seed({ subject: "draft", window: 15, signedInMinutesAgo: 40 });

    const result = await decide(sut, approvalId);

    expect(result.error?.code).toBe("REAUTH_REQUIRED");
    expect(approvals.rows.get(approvalId)!.status).toBe("pending");
    expect(audit.entries.map((entry) => entry.action)).toEqual(["approval.reauth_required"]);
  });

  it("refuses before any other decision work, so a stale sign-in re-checks no evidence", async () => {
    const { sut, reverifyCalls, approvalId } = await seed({ window: 15, signedInMinutesAgo: 40 });

    await decide(sut, approvalId);

    expect(reverifyCalls).toEqual([]);
  });

  it("accepts a decision from a sign-in inside the window", async () => {
    const { sut, approvals, approvalId } = await seed({ subject: "draft", window: 15, signedInMinutesAgo: 3 });

    expect((await decide(sut, approvalId)).error).toBeUndefined();
    expect(approvals.rows.get(approvalId)!.status).toBe("approved");
  });

  it("refuses a decision that names no sign-in when the step needs a recent one", async () => {
    const { sut, approvalId } = await seed({ subject: "draft", window: 15 });

    const result = await sut.execute({ approvalId, decidedByUserId: "manager-1", decision: "approved" });

    expect(result.error?.code).toBe("REAUTH_REQUIRED");
  });

  it("is satisfied by a certificate signature, which re-authenticates at the signing provider", async () => {
    const { sut, approvalId } = await seed({ subject: "draft", window: 15, signedInMinutesAgo: 400 });

    const result = await decide(sut, approvalId, {
      digitalSignature: { method: "certificate" } as never,
    });

    expect(result.error?.code).not.toBe("REAUTH_REQUIRED");
  });
});
