import { describe, expect, it } from "vitest";
import { ok, type ExtractionRun } from "@wayfinder/domain";
import { DecisionGovernance } from "./decision-governance";
import {
  InMemoryApprovals,
  InMemoryFlowNodes,
  InMemorySessions,
  RecordingAuditLogger,
  StubSeparationCheck,
  approvalNode,
  session,
  InMemoryFlowEdges,
  unversioned,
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

// The graph a session with no pinned version runs on: the live rows.
const liveGraph = (nodes: InMemoryFlowNodes) => {
  const sessions = new InMemorySessions();
  sessions.add(session());
  return { flowNodes: nodes, flowEdges: new InMemoryFlowEdges(), flowVersions: unversioned, sessions };
};

// A session pinned to a version whose subject is an analyse step, while the live
// draft no longer has that step at all.
const pinnedGraphWithoutLiveStep = () => {
  const sessions = new InMemorySessions();
  sessions.add(session({ flowVersionId: "version-1" }));
  return {
    flowNodes: new InMemoryFlowNodes(),
    flowEdges: new InMemoryFlowEdges(),
    flowVersions: {
      getById: async () =>
        ok({
          id: "version-1",
          createdAt: new Date(),
          snapshot: {
            flow: {},
            nodes: [{ id: "node-analyse", type: "analyse", name: "Review contracts", colour: null, positionX: 0, positionY: 0, config: {} }],
            edges: [],
          },
        } as never),
    },
    sessions,
  };
};

describe("DecisionGovernance.recheckEvidence", () => {
  const evidenceFor = (
    checkResult = { checked: 4, changes: [], unreadableDocumentIds: [] as string[] },
    graph: ReturnType<typeof liveGraph> | ReturnType<typeof pinnedGraphWithoutLiveStep> = liveGraph(analyseNodes()),
  ) => {
    const verifier = reverify(checkResult);
    const governance = new DecisionGovernance(undefined, new RecordingAuditLogger(), {
      ...graph,
      runs: runs({ id: "run-1" }),
      reverify: verifier,
    });
    return { governance, verifier };
  };

  it("re-checks a pinned session's analyse step after the draft deletes it", async () => {
    const { governance, verifier } = evidenceFor(undefined, pinnedGraphWithoutLiveStep());

    const recheck = await governance.recheckEvidence(await approval(), "node-analyse", "approver");

    expect(verifier.calls).toEqual([{ runId: "run-1", actorId: "approver" }]);
    expect(recheck?.runId).toBe("run-1");
  });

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
      ...liveGraph(analyseNodes()),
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

describe("DecisionGovernance.signIn", () => {
  const NOW = new Date("2026-12-17T10:00:00Z");
  const minutesAgo = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000);

  // The window on the version the session is pinned to; absent means the
  // session runs on the live rows.
  const pinnedVersion = (window: number | null) => ({
    getById: async () =>
      ok({
        id: "version-1",
        createdAt: NOW,
        snapshot: {
          flow: {},
          nodes: [
            {
              id: "node-appr",
              type: "approval",
              name: "Approve",
              colour: null,
              positionX: 0,
              positionY: 0,
              config: { approverSource: "first_level_supervisor", ...(window ? { requireRecentSignIn: window } : {}) },
            },
          ],
          edges: [],
        },
      } as never),
  });

  const seed = async (options: {
    window?: number;
    pinnedWindow?: number | null;
    signedInAt?: Date | null;
    mode?: "live" | "test";
    readFails?: boolean;
  }) => {
    const nodes = new InMemoryFlowNodes();
    nodes.add(approvalNode({ id: "node-appr", config: { approverSource: "first_level_supervisor", ...(options.window ? { requireRecentSignIn: options.window } : {}) } }));
    const sessions = new InMemorySessions();
    const pinned = options.pinnedWindow !== undefined;
    sessions.add(session({ ...(options.mode ? { mode: options.mode } : {}), ...(pinned ? { flowVersionId: "version-1" } : {}) }));
    const audit = new RecordingAuditLogger();
    const reads: string[] = [];
    const governance = new DecisionGovernance(undefined, audit, undefined, {
      flowNodes: nodes,
      sessions,
      flowEdges: new InMemoryFlowEdges(),
      flowVersions: pinned ? pinnedVersion(options.pinnedWindow ?? null) : unversioned,
      now: () => NOW,
      reader: {
        authenticatedAt: async (authSessionId) => {
          reads.push(authSessionId);
          if (options.readFails) return { error: { code: "INFRA_FAILURE", message: "down" } } as never;
          return ok(options.signedInAt === undefined ? minutesAgo(5) : options.signedInAt);
        },
      },
    });
    return { governance, audit, reads, approval: await approval() };
  };

  it("asks for nothing, and reads nothing, when the step sets no window", async () => {
    const { governance, approval: pending, reads } = await seed({});

    const check = await governance.signIn(pending, "auth-1");

    expect(check.data).toEqual({ windowMinutes: null, recent: true, skippedForTestRun: false });
    expect(reads).toEqual([]);
  });

  it("is satisfied by a sign-in inside the window", async () => {
    const { governance, approval: pending } = await seed({ window: 15, signedInAt: minutesAgo(10) });

    expect((await governance.signIn(pending, "auth-1")).data).toEqual({ windowMinutes: 15, recent: true, skippedForTestRun: false });
  });

  it("is not satisfied by an older sign-in", async () => {
    const { governance, approval: pending } = await seed({ window: 15, signedInAt: minutesAgo(40) });

    expect((await governance.signIn(pending, "auth-1")).data).toEqual({ windowMinutes: 15, recent: false, skippedForTestRun: false });
  });

  it("is not satisfied when the session is unknown or its sign-in time is not", async () => {
    const unknownTime = await seed({ window: 15, signedInAt: null });
    expect((await unknownTime.governance.signIn(unknownTime.approval, "auth-1")).data!.recent).toBe(false);

    const noSession = await seed({ window: 15 });
    expect((await noSession.governance.signIn(noSession.approval, null)).data!.recent).toBe(false);
  });

  it("holds a pinned session to its version's window after the draft drops it", async () => {
    const { governance, approval: pending } = await seed({ pinnedWindow: 15, signedInAt: minutesAgo(40) });

    expect((await governance.signIn(pending, "auth-1")).data).toEqual({ windowMinutes: 15, recent: false, skippedForTestRun: false });
  });

  it("does not apply a window the draft adds to a session pinned before it", async () => {
    const { governance, approval: pending } = await seed({ window: 15, pinnedWindow: null, signedInAt: minutesAgo(40) });

    expect((await governance.signIn(pending, "auth-1")).data!.windowMinutes).toBeNull();
  });

  it("skips the window in a test run and says so", async () => {
    const { governance, approval: pending } = await seed({ window: 15, signedInAt: minutesAgo(400), mode: "test" });

    expect((await governance.signIn(pending, "auth-1")).data).toEqual({ windowMinutes: 15, recent: true, skippedForTestRun: true });
  });

  it("refuses a decision from an older sign-in with the stable code, and audits it", async () => {
    const { governance, audit, approval: pending } = await seed({ window: 15, signedInAt: minutesAgo(40) });

    const result = await governance.requireRecentSignIn(pending, { authSessionId: "auth-1", actorId: "approver" });

    expect(result.error?.code).toBe("REAUTH_REQUIRED");
    expect(result.error?.message).toContain("15 minutes");
    expect(audit.entries).toEqual([
      expect.objectContaining({
        actorId: "approver",
        action: "approval.reauth_required",
        resourceId: pending.id,
        metadata: { windowMinutes: 15 },
      }),
    ]);
  });

  it("lets a decision through from a recent sign-in", async () => {
    const { governance, audit, approval: pending } = await seed({ window: 15, signedInAt: minutesAgo(1) });

    expect((await governance.requireRecentSignIn(pending, { authSessionId: "auth-1", actorId: "approver" })).error).toBeUndefined();
    expect(audit.entries).toEqual([]);
  });

  it("does not ask a certificate signature or an off-system nomination to sign in again", async () => {
    const { governance, approval: pending, reads } = await seed({ window: 15, signedInAt: minutesAgo(400) });

    const signed = await governance.requireRecentSignIn(pending, { authSessionId: "auth-1", actorId: "approver", satisfiedElsewhere: true });

    expect(signed.error).toBeUndefined();
    expect(reads).toEqual([]);
  });

  it("fails closed when the sign-in time cannot be read", async () => {
    const { governance, approval: pending } = await seed({ window: 15, readFails: true });

    expect((await governance.requireRecentSignIn(pending, { authSessionId: "auth-1", actorId: "approver" })).error?.code).toBe("REAUTH_REQUIRED");
  });

  it("decides as before when sign-in checks are not wired", async () => {
    const governance = new DecisionGovernance(undefined, new RecordingAuditLogger());

    expect((await governance.requireRecentSignIn(await approval(), { authSessionId: null, actorId: "approver" })).error).toBeUndefined();
  });
});

describe("DecisionGovernance.recheckLineage", () => {
  const failing = { recordId: "r1", fieldKey: "has_abn", documentId: "d1", from: "holds", to: "fails" };
  const lineageOf = (analyseRuns: Array<{ id: string; sessionId: string }>) => ({
    decidingSessionId: "session-1",
    decidedAt: "2026-12-18T00:00:00.000Z",
    sessions: [
      { id: "session-1", flowId: "f-end", flowName: "Sign-off", flowVersionId: "v", assigneeUserId: "u", outcome: "active" },
      { id: "session-legal", flowId: "f-legal", flowName: "Legal review", flowVersionId: "v", assigneeUserId: "u", outcome: "complete" },
      { id: "session-finance", flowId: "f-fin", flowName: "Finance review", flowVersionId: "v", assigneeUserId: "u", outcome: "complete" },
    ],
    approvals: [],
    handoffs: [],
    documents: [],
    analyseRuns: analyseRuns.map((run) => ({ ...run, nodeId: "node-analyse", model: null })),
    knowledge: { documents: [], chunks: [], injected: [] },
  });

  const build = (options: {
    lineage?: ReturnType<typeof lineageOf> | null;
    lineageError?: boolean;
    results?: Record<string, { checked: number; changes: unknown[]; unreadableDocumentIds: string[] }>;
    reverifyError?: string;
  }) => {
    const calls: { runId: string; actorId: string | null }[] = [];
    const governance = new DecisionGovernance(undefined, new RecordingAuditLogger(), undefined, undefined, {
      lineage: {
        execute: async () =>
          options.lineageError ? { error: { code: "INFRA_FAILURE", message: "down" } } : ok((options.lineage ?? null) as never),
      } as never,
      reverify: {
        execute: async (input: { runId: string; actorId: string | null }) => {
          calls.push(input);
          if (input.runId === options.reverifyError) return { error: { code: "INFRA_FAILURE", message: "storage" } } as never;
          return ok((options.results?.[input.runId] ?? { checked: 2, changes: [], unreadableDocumentIds: [] }) as never);
        },
      },
    });
    return { governance, calls };
  };

  it("re-checks the analyse runs of every contributing session, naming each session's flow", async () => {
    const { governance, calls } = build({
      lineage: lineageOf([
        { id: "run-legal", sessionId: "session-legal" },
        { id: "run-finance", sessionId: "session-finance" },
      ]),
      results: { "run-finance": { checked: 5, changes: [failing], unreadableDocumentIds: ["d9"] } },
    });

    const rechecks = await governance.recheckLineage(await approval(), "approver", []);

    expect(calls).toEqual([
      { runId: "run-legal", actorId: "approver" },
      { runId: "run-finance", actorId: "approver" },
    ]);
    expect(rechecks).toEqual([
      { sessionId: "session-legal", flowName: "Legal review", runId: "run-legal", checked: 2, nowFailing: [], unreadableDocumentIds: [] },
      { sessionId: "session-finance", flowName: "Finance review", runId: "run-finance", checked: 5, nowFailing: [failing], unreadableDocumentIds: ["d9"] },
    ]);
  });

  it("leaves out a run the decision already re-checked", async () => {
    const { governance, calls } = build({
      lineage: lineageOf([
        { id: "run-own", sessionId: "session-1" },
        { id: "run-legal", sessionId: "session-legal" },
      ]),
    });

    const rechecks = await governance.recheckLineage(await approval(), "approver", ["run-own"]);

    expect(calls.map((call) => call.runId)).toEqual(["run-legal"]);
    expect(rechecks.map((entry) => entry.runId)).toEqual(["run-legal"]);
  });

  it("re-checks nothing for a decision that followed no handoff", async () => {
    const { governance, calls } = build({ lineage: null });

    expect(await governance.recheckLineage(await approval(), "approver", [])).toEqual([]);
    expect(calls).toEqual([]);
  });

  it("is never a reason to block: an unreadable lineage or a run that cannot be re-checked is left out", async () => {
    const unreadable = build({ lineageError: true });
    expect(await unreadable.governance.recheckLineage(await approval(), "approver", [])).toEqual([]);

    const partial = build({
      lineage: lineageOf([
        { id: "run-legal", sessionId: "session-legal" },
        { id: "run-finance", sessionId: "session-finance" },
      ]),
      reverifyError: "run-legal",
    });
    const rechecks = await partial.governance.recheckLineage(await approval(), "approver", []);

    expect(rechecks.map((entry) => entry.runId)).toEqual(["run-finance"]);
  });

  it("does nothing when no lineage is wired", async () => {
    const governance = new DecisionGovernance(undefined, new RecordingAuditLogger());

    expect(await governance.recheckLineage(await approval(), "approver", [])).toEqual([]);
  });
});
