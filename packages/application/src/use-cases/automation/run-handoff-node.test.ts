import { describe, expect, it } from "vitest";
import {
  buildFlowSnapshot,
  domainError,
  err,
  ok,
  type Approval,
  type Case,
  type Flow,
  type FlowNode,
  type FlowVersion,
  type HandoffTarget,
  type NewSessionHandoff,
  type NewSessionMessage,
  type Result,
  type Session,
  type SessionMessage,
  type SessionStepOutput,
  type SessionUpload,
  type SessionHandoff,
  type SessionHandoffUpdate,
  type TriggerInput,
  type User,
} from "@wayfinder/domain";
import type { StartUnattendedRunInput, StartUnattendedRunOutput } from "./start-unattended-run";
import { RunHandoffNode } from "./run-handoff-node";

const flow = (id: string, overrides: Partial<Flow> = {}): Flow => ({
  id,
  name: id === "flow-a" ? "Triage" : "Executive sign-off",
  description: null,
  icon: null,
  expertRole: null,
  ownerUserId: "owner-1",
  flowType: "guided",
  status: "published",
  visibility: { kind: "private" },
  permissions: [],
  contextDocs: [],
  triggerInputs: [],
  acceptsHandoffsFrom: [],
  deletedAt: null,
  createdAt: new Date(0),
  updatedAt: new Date(0),
  ...overrides,
});

const versionOf = (target: Flow): FlowVersion =>
  ({
    id: `version-of-${target.id}`,
    flowId: target.id,
    versionNumber: 1,
    status: "published",
    snapshot: buildFlowSnapshot(target, [], []),
    createdAt: new Date(0),
    updatedAt: new Date(0),
  }) as unknown as FlowVersion;

const person = (id: string, name: string): User => ({ id, name, email: `${id}@agency.gov.au` }) as User;

const session = (overrides: Partial<Session> = {}): Session =>
  ({
    id: "session-a",
    flowId: "flow-a",
    userId: "operator-1",
    status: "active",
    title: "Contract 42",
    currentNodeId: "handoff-node",
    caseId: null,
    ...overrides,
  }) as Session;

const node = (targets: HandoffTarget[]): FlowNode =>
  ({ id: "handoff-node", flowId: "flow-a", type: "handoff", name: "Hand off", config: { targets } }) as FlowNode;

const target = (overrides: Partial<HandoffTarget> = {}): HandoffTarget => ({
  flowId: "flow-b",
  inputMapping: { amount: { kind: "literal", value: "4200" } },
  mode: "continue",
  assignee: { mode: "source_owner" },
  ...overrides,
});

const amountInput: TriggerInput = { key: "amount", label: "Amount", type: "number", required: true };

interface BuildOptions {
  targetFlows?: Record<string, Flow | null>;
  users?: User[];
  supervisor?: string | null;
  holders?: { userId: string | null }[];
  startFailure?: Extract<StartUnattendedRunOutput, { started: false }>;
  // Flows whose session cannot be started, by the reason given.
  startFailures?: Record<string, string>;
  existing?: SessionHandoff[];
  uploads?: SessionUpload[];
  carryFailure?: boolean;
  // Handoffs already made in the case, by other sessions.
  caseRows?: SessionHandoff[];
  endpointSessions?: Record<string, Session>;
  sourceApprovals?: Approval[];
  waitReleased?: boolean;
  createFailure?: { code: string; message: string };
  // The write that marks a handoff delivered fails.
  deliveryWriteFails?: boolean;
  recordFails?: boolean;
  settleFails?: boolean;
  approvalsFail?: boolean;
}

const build = (options: BuildOptions = {}) => {
  const targetFlows = options.targetFlows ?? {
    "flow-b": flow("flow-b", { triggerInputs: [amountInput], acceptsHandoffsFrom: ["flow-a"] }),
  };
  const users = options.users ?? [person("operator-1", "Olive"), person("exec-1", "Eddie")];
  const handoffRows: SessionHandoff[] = [...(options.existing ?? [])];
  const updates: Array<{ id: string; patch: SessionHandoffUpdate }> = [];
  const cases: Case[] = [];
  const sessionPatches: Array<{ id: string; patch: Record<string, unknown> }> = [];
  const starts: StartUnattendedRunInput[] = [];
  const audit: Array<{ action: string; resourceId: string | null; metadata?: Record<string, unknown> | null }> = [];
  const messages: Array<NewSessionMessage> = [];
  const outputs: Array<{ fields: Array<{ key: string; value: string }> }> = [];
  const carries: Array<{ toSessionId: string; uploadIds: string[] }> = [];
  const locks: string[] = [];
  let settles = 0;
  let sessionCounter = 0;

  const useCase = new RunHandoffNode({
    flows: { findById: async (id: string) => ok(targetFlows[id] ?? null) },
    flowVersions: {
      latestPublished: async (flowId: string) => {
        const found = targetFlows[flowId];
        return ok(found && found.status === "published" ? versionOf(found) : null);
      },
    },
    users: { findById: async (id: string) => ok(users.find((user) => user.id === id) ?? null) },
    reportingLine: {
      suggest: async () =>
        ok(options.supervisor ? { suggestedApproverUserId: options.supervisor } : { unresolved: true as const }),
      findPositionHolder: async () =>
        ok((options.holders ?? []).map((holder) => ({ ...holder }) as never)),
    },
    sessions: {
      update: async (id: string, patch: Record<string, unknown>) => {
        sessionPatches.push({ id, patch });
        return ok({ id } as Session);
      },
      findById: async (id: string) => ok(options.endpointSessions?.[id] ?? null),
    },
    approvals: {
      listBySession: async () =>
        options.approvalsFail ? err(domainError("INFRA_FAILURE", "approvals down")) : ok(options.sourceApprovals ?? []),
    },
    settleWaiting: {
      execute: async () => {
        settles += 1;
        if (options.settleFails) return err(domainError("INFRA_FAILURE", "settle down"));
        return ok({ released: options.waitReleased ?? false, waiting: options.waitReleased ? 0 : 1 });
      },
    },
    cases: {
      create: async (input) => {
        const created = { id: `case-${cases.length + 1}`, ...input, createdAt: new Date(0), updatedAt: new Date(0) } as Case;
        cases.push(created);
        return ok(created);
      },
      withLock: async <Value,>(caseId: string, action: () => Promise<Result<Value>>) => {
        locks.push(caseId);
        return action();
      },
    },
    handoffs: {
      listBySourceNode: async () => ok(handoffRows),
      listByCase: async () => ok([...(options.caseRows ?? []), ...handoffRows]),
      create: async (input: NewSessionHandoff) => {
        if (options.createFailure) return err(domainError(options.createFailure.code as never, options.createFailure.message));
        const row = {
          ...input,
          slot: input.slot ?? null,
          toSessionId: null,
          status: "created",
          result: null,
          resultSha256: null,
          createdAt: new Date(0),
          updatedAt: new Date(0),
        } as SessionHandoff;
        handoffRows.push(row);
        return ok(row);
      },
      update: async (id: string, patch: SessionHandoffUpdate) => {
        if (options.deliveryWriteFails && patch.toSessionId) return err(domainError("INFRA_FAILURE", "db down"));
        updates.push({ id, patch });
        const row = handoffRows.find((candidate) => candidate.id === id)!;
        Object.assign(row, patch);
        return ok(row);
      },
    },
    startRun: {
      execute: async (input: StartUnattendedRunInput) => {
        starts.push(input);
        if (options.startFailure) return ok(options.startFailure);
        const refusal = options.startFailures?.[input.flowId];
        if (refusal) return ok({ started: false as const, reason: "flow_unavailable" as const, message: refusal });
        sessionCounter += 1;
        return ok({
          started: true as const,
          session: { id: `session-b${sessionCounter}`, userId: input.runAsUserId, caseId: input.caseId } as Session,
        });
      },
    },
    sessionUploads: { listBySession: async () => ok(options.uploads ?? []) },
    documentCarrier: {
      execute: async (carry: { toSessionId: string; uploads: SessionUpload[] }) => {
        carries.push({ toSessionId: carry.toSessionId, uploadIds: carry.uploads.map((upload) => upload.id) });
        if (options.carryFailure) return err(domainError("INFRA_FAILURE", "storage down"));
        return ok(
          carry.uploads.map((upload) => ({
            fromUploadId: upload.id,
            toUploadId: `copy-of-${upload.id}`,
            filename: upload.filename,
            sha256: `hash-of-${upload.id}`,
          })),
        );
      },
    },
    languageModel: {} as never,
    sessionMessages: {
      create: async (message: NewSessionMessage) => {
        if (options.recordFails) return err(domainError("INFRA_FAILURE", "messages down"));
        messages.push(message);
        return ok({ id: "message-1" } as never);
      },
    },
    sessionStepOutputs: {
      create: async (output: { fields: Array<{ key: string; value: string }> }) => {
        outputs.push(output);
        return ok({ id: "output-1" } as never);
      },
    },
    auditLogger: {
      log: async (event: { action: string; resourceId: string | null; metadata?: Record<string, unknown> | null }) => {
        audit.push(event);
        return ok(true as const);
      },
    },
    sha256Hex: (input: string) => `sha:${input.length}`,
    newId: (() => {
      let counter = 0;
      return () => `handoff-${(counter += 1)}`;
    })(),
  });

  const run = (config: {
    session?: Session;
    targets?: HandoffTarget[];
    sourceFlow?: Flow;
    sourceMessages?: SessionMessage[];
    priorStepOutputs?: SessionStepOutput[];
  }) =>
    useCase.execute({
      session: config.session ?? session(),
      flow: config.sourceFlow ?? flow("flow-a"),
      nodes: [],
      node: node(config.targets ?? [target()]),
      messages: config.sourceMessages ?? [],
      priorStepOutputs: config.priorStepOutputs ?? [],
    });

  return {
    run,
    handoffRows,
    updates,
    cases,
    sessionPatches,
    starts,
    audit,
    messages,
    outputs,
    carries,
    locks,
    settleCalls: () => settles,
  };
};

describe("RunHandoffNode", () => {
  it("creates one handoff and one session owned by the assignee, in a new case", async () => {
    const harness = build();

    const result = await harness.run({ targets: [target({ assignee: { mode: "named_user", userId: "exec-1" } })] });

    expect(result.error).toBeUndefined();
    expect(harness.cases).toHaveLength(1);
    expect(harness.cases[0]).toMatchObject({ rootSessionId: "session-a", title: "Triage · Contract 42" });
    expect(harness.sessionPatches).toContainEqual({ id: "session-a", patch: { caseId: "case-1" } });
    expect(harness.handoffRows).toHaveLength(1);
    expect(harness.starts).toHaveLength(1);
    expect(harness.starts[0]).toMatchObject({
      flowId: "flow-b",
      runAsUserId: "exec-1",
      origin: "handoff",
      triggerSourceId: "handoff-1",
      sourceName: "Triage",
      caseId: "case-1",
      inputs: { amount: 4200 },
    });
    expect(harness.handoffRows[0]).toMatchObject({
      id: "handoff-1",
      caseId: "case-1",
      fromSessionId: "session-a",
      fromNodeId: "handoff-node",
      toFlowId: "flow-b",
      toFlowVersionId: "version-of-flow-b",
      status: "delivered",
      toSessionId: "session-b1",
    });
    expect(result.data?.delivered.map((delivered) => delivered.id)).toEqual(["session-b1"]);
  });

  it("keeps the source's own case when it already has one", async () => {
    const harness = build();

    await harness.run({ session: session({ caseId: "case-existing" }) });

    expect(harness.cases).toHaveLength(0);
    expect(harness.starts[0]!.caseId).toBe("case-existing");
  });

  it("fans out to every target and gives each its own owner", async () => {
    const harness = build({
      targetFlows: {
        "flow-b": flow("flow-b", { triggerInputs: [amountInput], acceptsHandoffsFrom: ["flow-a"] }),
        "flow-c": flow("flow-c", { acceptsHandoffsFrom: ["flow-a"] }),
      },
    });

    await harness.run({
      targets: [target(), target({ flowId: "flow-c", inputMapping: {}, assignee: { mode: "source_owner" } })],
    });

    expect(harness.starts.map((start) => start.flowId)).toEqual(["flow-b", "flow-c"]);
    expect(harness.handoffRows).toHaveLength(2);
    expect(harness.cases).toHaveLength(1);
  });

  it("refuses a target that does not accept the source flow, before writing anything", async () => {
    const harness = build({
      targetFlows: { "flow-b": flow("flow-b", { triggerInputs: [amountInput], acceptsHandoffsFrom: ["flow-z"] }) },
    });

    const result = await harness.run({});

    expect(result.error?.message).toContain("does not accept handoffs from Triage");
    expect(harness.cases).toHaveLength(0);
    expect(harness.handoffRows).toHaveLength(0);
    expect(harness.starts).toHaveLength(0);
    expect(harness.sessionPatches).toHaveLength(0);
  });

  it("refuses the whole step when one of several targets is refused, so none starts", async () => {
    const harness = build({
      targetFlows: {
        "flow-b": flow("flow-b", { triggerInputs: [amountInput], acceptsHandoffsFrom: ["flow-a"] }),
        "flow-c": flow("flow-c", { acceptsHandoffsFrom: [] }),
      },
    });

    const result = await harness.run({ targets: [target(), target({ flowId: "flow-c", inputMapping: {} })] });

    expect(result.error).toBeDefined();
    expect(harness.starts).toHaveLength(0);
    expect(harness.handoffRows).toHaveLength(0);
  });

  it("refuses a mapping that leaves a required input of the target unbound", async () => {
    const harness = build();

    const result = await harness.run({ targets: [target({ inputMapping: {} })] });

    expect(result.error?.message).toContain('required input "amount"');
    expect(harness.handoffRows).toHaveLength(0);
  });

  it("refuses a flow that is not published", async () => {
    const harness = build({ targetFlows: { "flow-b": null } });

    const result = await harness.run({});

    expect(result.error?.message).toContain("not published");
    expect(harness.handoffRows).toHaveLength(0);
  });

  it("refuses a flow handing off to itself", async () => {
    const harness = build();

    const result = await harness.run({ targets: [target({ flowId: "flow-a" })] });

    expect(result.error?.message).toContain("cannot hand off to its own flow");
    expect(harness.handoffRows).toHaveLength(0);
  });

  it("resolves a supervisor assignee through the reporting line", async () => {
    const harness = build({ supervisor: "exec-1" });

    await harness.run({ targets: [target({ assignee: { mode: "first_level_supervisor" } })] });

    expect(harness.starts[0]!.runAsUserId).toBe("exec-1");
  });

  it("refuses when the assignee cannot be resolved, creating nothing", async () => {
    const harness = build({ supervisor: null });

    const result = await harness.run({ targets: [target({ assignee: { mode: "second_level_supervisor" } })] });

    expect(result.error?.message).toContain("could not be resolved");
    expect(harness.handoffRows).toHaveLength(0);
  });

  it("assigns a dynamic target only when exactly one person holds the position", async () => {
    const single = build({ holders: [{ userId: "exec-1" }] });
    await single.run({ targets: [target({ assignee: { mode: "dynamic", roleHint: "Director" } })] });
    expect(single.starts[0]!.runAsUserId).toBe("exec-1");

    const several = build({ holders: [{ userId: "exec-1" }, { userId: "operator-1" }] });
    const refused = await several.run({ targets: [target({ assignee: { mode: "dynamic", roleHint: "Director" } })] });
    expect(refused.error).toBeDefined();
    expect(several.handoffRows).toHaveLength(0);
  });

  it("records a failed handoff when the target session cannot be started", async () => {
    const harness = build({
      startFailure: { started: false, reason: "run_as_unavailable", message: "The run-as user no longer exists." },
    });

    const result = await harness.run({});

    expect(result.error?.message).toContain("The run-as user no longer exists.");
    expect(harness.handoffRows[0]).toMatchObject({ status: "failed", toSessionId: null });
    expect(harness.audit.map((event) => event.action)).toEqual(["handoff.created", "handoff.failed"]);
  });

  it("writes audit events carrying the case and the handoff id", async () => {
    const harness = build();

    await harness.run({});

    expect(harness.audit.map((event) => event.action)).toEqual(["handoff.created", "handoff.delivered"]);
    expect(harness.audit[0]).toMatchObject({
      resourceId: "handoff-1",
      metadata: { caseId: "case-1", handoffId: "handoff-1", fromSessionId: "session-a", toFlowId: "flow-b" },
    });
  });

  it("does not start a flow twice when the step is run again after it already handed off", async () => {
    const harness = build();
    await harness.run({});

    const again = await harness.run({});

    expect(again.error).toBeUndefined();
    expect(harness.starts).toHaveLength(1);
    expect(again.data?.delivered).toEqual([]);
  });

  it("starts nothing from a test run and says so", async () => {
    const harness = build();

    const result = await harness.run({ session: session({ mode: "test" }) });

    expect(result.error).toBeUndefined();
    expect(harness.starts).toHaveLength(0);
    expect(harness.handoffRows).toHaveLength(0);
    expect(harness.messages[0]!.content).toContain("Test run");
  });

  it("records what was handed off on the source session", async () => {
    const harness = build();

    await harness.run({ targets: [target({ assignee: { mode: "named_user", userId: "exec-1" } })] });

    expect(harness.messages[0]!.content).toBe("Handed off to Executive sign-off, assigned to Eddie.");
    expect(harness.outputs[0]!.fields).toEqual([
      expect.objectContaining({ key: "handoffs", value: "Executive sign-off → Eddie" }),
    ]);
  });
});

describe("RunHandoffNode — carried documents", () => {
  const upload = (id: string, createdAtMinute: number): SessionUpload =>
    ({ id, filename: `${id}.pdf`, createdAt: new Date(Date.UTC(2026, 0, 1, 10, createdAtMinute)) }) as SessionUpload;
  const stepMessage = (stepNodeId: string, minute: number): SessionMessage =>
    ({ stepNodeId, createdAt: new Date(Date.UTC(2026, 0, 1, 10, minute)) }) as SessionMessage;

  const uploads = [upload("early", 5), upload("late", 15)];
  const sourceMessages = [stepMessage("intake", 0), stepMessage("review", 10)];

  it("carries nothing unless the target asks for documents", async () => {
    const harness = build({ uploads });

    await harness.run({ sourceMessages });

    expect(harness.carries).toEqual([{ toSessionId: "session-b1", uploadIds: [] }]);
    expect(harness.updates.at(-1)?.patch.carriedDocuments).toEqual([]);
  });

  it("copies every upload into the new session when the target asks for all", async () => {
    const harness = build({ uploads });

    await harness.run({ targets: [target({ carryDocuments: "all" })], sourceMessages });

    expect(harness.carries).toEqual([{ toSessionId: "session-b1", uploadIds: ["early", "late"] }]);
  });

  it("copies only the uploads of the chosen steps when the target asks for selected", async () => {
    const harness = build({ uploads });

    await harness.run({
      targets: [target({ carryDocuments: "selected", carryFromSteps: ["review"] })],
      sourceMessages,
    });

    expect(harness.carries).toEqual([{ toSessionId: "session-b1", uploadIds: ["late"] }]);
  });

  it("records the carried documents and their hashes on the handoff", async () => {
    const harness = build({ uploads });

    await harness.run({ targets: [target({ carryDocuments: "all" })], sourceMessages });

    expect(harness.updates.at(-1)?.patch).toMatchObject({
      status: "delivered",
      carriedDocuments: [
        { fromUploadId: "early", toUploadId: "copy-of-early", filename: "early.pdf", sha256: "hash-of-early" },
        { fromUploadId: "late", toUploadId: "copy-of-late", filename: "late.pdf", sha256: "hash-of-late" },
      ],
    });
  });

  it("fails the handoff when the documents cannot be carried", async () => {
    const harness = build({ uploads, carryFailure: true });

    const result = await harness.run({ targets: [target({ carryDocuments: "all" })], sourceMessages });

    expect(result.error).toBeDefined();
    expect(harness.handoffRows[0]?.status).toBe("failed");
    expect(harness.audit.map((event) => event.action)).toEqual(["handoff.created", "handoff.failed"]);
  });
});


describe("RunHandoffNode — contribution slots", () => {
  const slotted = (overrides: Partial<HandoffTarget> = {}) => target({ slot: "finance", ...overrides });

  const slotFlow = (overrides: Partial<Flow> = {}) =>
    flow("flow-b", {
      triggerInputs: [amountInput],
      acceptsHandoffsFrom: ["flow-a"],
      contributionSlots: [
        { key: "finance", label: "Finance", sourceFlowIds: [], fields: [{ key: "amount", label: "Amount" }], required: true },
      ],
      ...overrides,
    });

  it("files the handoff in the slot, reporting the source's outcome and who decided it", async () => {
    const harness = build({
      targetFlows: { "flow-b": slotFlow() },
      sourceApprovals: [
        { status: "approved", decidedAt: new Date("2026-12-17T00:00:00.000Z"), decidedByUserId: "finance-lead" } as Approval,
      ],
    });

    const result = await harness.run({ targets: [slotted()] });

    expect(result.error).toBeUndefined();
    expect(harness.handoffRows[0]).toMatchObject({
      slot: "finance",
      status: "completed",
      toSessionId: "session-b1",
      result: { status: "approved", decidedByUserId: "finance-lead" },
    });
    expect(harness.handoffRows[0]!.resultSha256).toMatch(/^sha:/);
    expect(harness.audit.map((event) => event.action)).toEqual([
      "handoff.created",
      "handoff.delivered",
      "contribution.received",
    ]);
    expect(harness.audit.at(-1)!.metadata).toMatchObject({ caseId: "case-1", slot: "finance", status: "approved" });
  });

  it("serialises the arrival under the case lock", async () => {
    const harness = build({ targetFlows: { "flow-b": slotFlow() } });

    await harness.run({ targets: [slotted()] });

    expect(harness.locks).toEqual(["case-1"]);
  });

  it("joins the endpoint session the case already has instead of starting another", async () => {
    const endpoint = { id: "endpoint-session", userId: "exec-1", caseId: "case-existing" } as Session;
    const earlier = {
      id: "earlier",
      toFlowId: "flow-b",
      toSessionId: "endpoint-session",
      slot: "legal",
      status: "completed",
      caseId: "case-existing",
    } as SessionHandoff;
    const harness = build({
      targetFlows: { "flow-b": slotFlow() },
      caseRows: [earlier],
      endpointSessions: { "endpoint-session": endpoint },
    });

    const result = await harness.run({ session: session({ caseId: "case-existing" }), targets: [slotted()] });

    expect(harness.starts).toHaveLength(0);
    expect(harness.handoffRows[0]).toMatchObject({ toSessionId: "endpoint-session", slot: "finance" });
    expect(result.data?.delivered.map((delivered) => delivered.id)).toEqual(["endpoint-session"]);
  });

  it("does not take a failed earlier handoff for the endpoint", async () => {
    const failed = { id: "f", toFlowId: "flow-b", toSessionId: "dead", slot: "legal", status: "failed", caseId: "case-existing" } as SessionHandoff;
    const harness = build({ targetFlows: { "flow-b": slotFlow() }, caseRows: [failed] });

    await harness.run({ session: session({ caseId: "case-existing" }), targets: [slotted()] });

    expect(harness.starts).toHaveLength(1);
  });

  it("refuses a slot the target does not declare, before writing anything", async () => {
    const harness = build({ targetFlows: { "flow-b": slotFlow() } });

    const result = await harness.run({ targets: [slotted({ slot: "legal" })] });

    expect(result.error?.message).toContain('"legal"');
    expect(harness.handoffRows).toHaveLength(0);
  });

  it("refuses a slot that names the flows it accepts when the source is not one of them", async () => {
    const harness = build({
      targetFlows: {
        "flow-b": slotFlow({
          contributionSlots: [{ key: "finance", label: "Finance", sourceFlowIds: ["flow-z"], fields: [], required: true }],
        }),
      },
    });

    const result = await harness.run({ targets: [slotted()] });

    expect(result.error?.code).toBe("FORBIDDEN");
    expect(result.error?.message).toContain("Finance");
    expect(harness.handoffRows).toHaveLength(0);
  });

  it("explains a slot that already holds a contribution", async () => {
    const harness = build({
      targetFlows: { "flow-b": slotFlow() },
      createFailure: { code: "CONFLICT", message: "duplicate" },
    });

    const result = await harness.run({ targets: [slotted()] });

    expect(result.error?.message).toContain("already holds a contribution");
  });
});

describe("RunHandoffNode — waiting for results", () => {
  const waiting = (overrides: Partial<HandoffTarget> = {}) => target({ mode: "wait", ...overrides });

  it("files each waited-on handoff in an implicit slot of the waiting step, leaving it open until the target reports", async () => {
    const harness = build();

    const result = await harness.run({ targets: [waiting()] });

    expect(harness.handoffRows[0]).toMatchObject({ slot: "wait:session-a:handoff-node", mode: "wait", status: "delivered" });
    expect(harness.handoffRows[0]!.result).toBeNull();
    expect(result.data?.awaiting).toBe(true);
    expect(harness.audit.map((event) => event.action)).not.toContain("contribution.received");
  });

  it("does not lock the case, since no endpoint is shared", async () => {
    const harness = build();

    await harness.run({ targets: [waiting()] });

    expect(harness.locks).toEqual([]);
  });

  it("checks again on a re-run and goes on once every target has reported", async () => {
    const first = build();
    await first.run({ targets: [waiting()] });
    const rerun = build({ existing: first.handoffRows, waitReleased: true });

    const result = await rerun.run({ targets: [waiting()] });

    expect(rerun.starts).toHaveLength(0);
    expect(rerun.settleCalls()).toBe(1);
    expect(result.data).toMatchObject({ delivered: [], awaiting: false });
  });

  it("keeps waiting on a re-run while a target has not reported", async () => {
    const first = build();
    await first.run({ targets: [waiting()] });
    const rerun = build({ existing: first.handoffRows, waitReleased: false });

    expect((await rerun.run({ targets: [waiting()] })).data?.awaiting).toBe(true);
  });

  it("does not wait on a step whose targets all continue", async () => {
    const harness = build();

    const result = await harness.run({});

    expect(harness.settleCalls()).toBe(0);
    expect(result.data?.awaiting).toBe(false);
  });

  it("does not wait in a test run", async () => {
    const harness = build();

    const result = await harness.run({ session: session({ mode: "test" }), targets: [waiting()] });

    expect(result.data?.awaiting).toBe(false);
  });
});

describe("RunHandoffNode — across organisations", () => {
  const inOrganisation = (user: User, organisationId: string): User => ({ ...user, organisationId }) as User;
  const users = [
    inOrganisation(person("owner-a", "Alice"), "org-1"),
    inOrganisation(person("owner-b", "Bob"), "org-2"),
    inOrganisation(person("operator-1", "Olive"), "org-1"),
    inOrganisation(person("exec-2", "Eddie"), "org-2"),
    inOrganisation(person("exec-1", "Ed"), "org-1"),
  ];
  const sourceFlow = flow("flow-a", { ownerUserId: "owner-a" });
  const targetFlow = (overrides: Partial<Flow> = {}) =>
    flow("flow-b", { ownerUserId: "owner-b", triggerInputs: [amountInput], acceptsHandoffsFrom: ["flow-a"], ...overrides });

  it("starts a session for an assignee in the target's organisation when the target names the source", async () => {
    const harness = build({ users, targetFlows: { "flow-b": targetFlow() } });

    const result = await harness.run({
      sourceFlow,
      targets: [target({ assignee: { mode: "named_user", userId: "exec-2" } })],
    });

    expect(result.error).toBeUndefined();
    expect(harness.starts[0]).toMatchObject({ runAsUserId: "exec-2" });
  });

  it("refuses an assignee outside the target's organisation, before any row exists, and audits it", async () => {
    const harness = build({ users, targetFlows: { "flow-b": targetFlow() } });

    const result = await harness.run({
      sourceFlow,
      targets: [target({ assignee: { mode: "named_user", userId: "exec-1" } })],
    });

    expect(result.error?.code).toBe("FORBIDDEN");
    expect(result.error?.message).toContain("is in another organisation");
    expect(harness.handoffRows).toHaveLength(0);
    expect(harness.cases).toHaveLength(0);
    expect(harness.starts).toHaveLength(0);
    expect(harness.audit).toEqual([
      expect.objectContaining({ action: "handoff.refused", resourceId: "flow-b", metadata: expect.objectContaining({ fromFlowId: "flow-a" }) }),
    ]);
  });

  it("refuses the source's own owner as assignee, as they are in the other organisation", async () => {
    const harness = build({ users, targetFlows: { "flow-b": targetFlow() } });

    const result = await harness.run({ sourceFlow, targets: [target({ assignee: { mode: "source_owner" } })] });

    expect(result.error?.code).toBe("FORBIDDEN");
    expect(harness.handoffRows).toHaveLength(0);
  });

  it("refuses a target whose acceptance does not name the source, and audits it", async () => {
    const harness = build({ users, targetFlows: { "flow-b": targetFlow({ acceptsHandoffsFrom: ["flow-z"] }) } });

    const result = await harness.run({
      sourceFlow,
      targets: [target({ assignee: { mode: "named_user", userId: "exec-2" } })],
    });

    expect(result.error?.code).toBe("FORBIDDEN");
    expect(harness.handoffRows).toHaveLength(0);
    expect(harness.audit.map((event) => event.action)).toEqual(["handoff.refused"]);
  });

  it("accepts an acceptance entry that also allows case analysis", async () => {
    const harness = build({
      users,
      targetFlows: { "flow-b": targetFlow({ acceptsHandoffsFrom: [{ flowId: "flow-a", allowCaseAnalysis: true }] }) },
    });

    const result = await harness.run({
      sourceFlow,
      targets: [target({ assignee: { mode: "named_user", userId: "exec-2" } })],
    });

    expect(result.error).toBeUndefined();
  });

  it("does not look at organisations for a handoff within one", async () => {
    const harness = build({ users, targetFlows: { "flow-b": targetFlow({ ownerUserId: "owner-a" }) } });

    const result = await harness.run({ sourceFlow, targets: [target({ assignee: { mode: "source_owner" } })] });

    expect(result.error).toBeUndefined();
    expect(harness.audit.map((event) => event.action)).not.toContain("handoff.refused");
  });
});

describe("RunHandoffNode — a contribution sent back for changes", () => {
  const slotFlow = flow("flow-b", {
    triggerInputs: [amountInput],
    acceptsHandoffsFrom: ["flow-a"],
    contributionSlots: [
      { key: "finance", label: "Finance", sourceFlowIds: [], fields: [{ key: "amount", label: "Amount" }], required: true },
      { key: "legal", label: "Legal", sourceFlowIds: [], fields: [], required: true },
    ],
  });
  const finance = (amount = "4200") =>
    target({ slot: "finance", inputMapping: { amount: { kind: "literal", value: amount } } });
  const legal = target({ slot: "legal" });
  const source = session({ caseId: "case-1" });

  const earlier = (overrides: Partial<SessionHandoff>): SessionHandoff =>
    ({
      id: "first-finance",
      caseId: "case-1",
      fromSessionId: "session-a",
      fromNodeId: "handoff-node",
      toFlowId: "flow-b",
      toSessionId: "endpoint",
      slot: "finance",
      mode: "continue",
      status: "superseded",
      ...overrides,
    }) as SessionHandoff;
  const endpoint = (overrides: Partial<Session> = {}): Session =>
    ({
      id: "endpoint",
      userId: "exec-1",
      caseId: "case-1",
      currentNodeId: "entry",
      triggerSourceId: "first-finance",
      triggerPayload: { inputs: { amount: 1 }, raw: { amount: 1 }, itemId: null },
      ...overrides,
    }) as Session;
  const reworked = (options: BuildOptions = {}) =>
    build({
      targetFlows: { "flow-b": slotFlow },
      existing: [earlier({})],
      endpointSessions: { endpoint: endpoint() },
      ...options,
    });

  it("hands the redone contribution to the same slot of the same endpoint session", async () => {
    const harness = reworked();

    const result = await harness.run({ session: source, targets: [finance()] });

    expect(result.error).toBeUndefined();
    expect(harness.starts).toHaveLength(0);
    expect(harness.handoffRows).toHaveLength(2);
    expect(harness.handoffRows[0]!.status).toBe("superseded");
    expect(harness.handoffRows[1]).toMatchObject({ slot: "finance", status: "completed", toSessionId: "endpoint" });
    expect(result.data?.delivered.map((delivered) => delivered.id)).toEqual(["endpoint"]);
  });

  it("redoes only the slot sent back when one step fills several slots of a flow", async () => {
    const harness = reworked({
      existing: [earlier({}), earlier({ id: "first-legal", slot: "legal", status: "completed" })],
    });

    await harness.run({ session: source, targets: [finance(), legal] });

    expect(harness.handoffRows.slice(2).map((row) => row.slot)).toEqual(["finance"]);
  });

  it("does not hand off again once the redone contribution has arrived", async () => {
    const harness = reworked();
    await harness.run({ session: source, targets: [finance()] });

    const again = await harness.run({ session: source, targets: [finance()] });

    expect(harness.handoffRows).toHaveLength(2);
    expect(again.data?.delivered).toEqual([]);
  });

  it("replaces the endpoint's starting inputs when the contribution that started it is redone", async () => {
    const harness = reworked();

    await harness.run({ session: source, targets: [finance("9900")] });

    expect(harness.sessionPatches).toContainEqual({
      id: "endpoint",
      patch: { triggerPayload: { inputs: { amount: 9900 }, raw: { amount: 9900 }, itemId: null } },
    });
    const told = harness.messages.find((message) => message.sessionId === "endpoint");
    expect(told).toMatchObject({ role: "system", content: 'Updated by a handoff from "Triage".', stepNodeId: "entry" });
    expect(told!.aiPayload?.contextGathered).toContainEqual({ key: "Handoff · Amount", value: "9900" });
  });

  it("leaves the starting inputs alone when another slot's contribution is redone", async () => {
    const harness = reworked({
      existing: [
        earlier({ status: "completed" }),
        earlier({ id: "first-legal", slot: "legal", status: "superseded" }),
      ],
    });

    await harness.run({ session: source, targets: [finance(), legal] });

    expect(harness.handoffRows.at(-1)).toMatchObject({ slot: "legal", toSessionId: "endpoint" });
    expect(harness.sessionPatches).toEqual([]);
    expect(harness.messages.every((message) => message.sessionId === "session-a")).toBe(true);
  });

  it("keeps an endpoint it joined open when the redelivery fails", async () => {
    const harness = reworked({ carryFailure: true });

    const result = await harness.run({ session: source, targets: [finance()] });

    expect(result.error).toBeDefined();
    expect(harness.handoffRows.at(-1)?.status).toBe("failed");
    expect(harness.sessionPatches).toEqual([]);
  });
});

describe("RunHandoffNode — some targets fail", () => {
  const targetFlows = {
    "flow-b": flow("flow-b", { name: "Legal", acceptsHandoffsFrom: ["flow-a"] }),
    "flow-c": flow("flow-c", { name: "Finance", acceptsHandoffsFrom: ["flow-a"] }),
    "flow-d": flow("flow-d", { name: "Privacy", acceptsHandoffsFrom: ["flow-a"] }),
  };
  const to = (flowId: string, overrides: Partial<HandoffTarget> = {}) =>
    target({ flowId, inputMapping: {}, ...overrides });
  const targets = [to("flow-b"), to("flow-c"), to("flow-d")];

  it("returns every delivered session to be started, with why the step failed", async () => {
    const harness = build({ targetFlows, startFailures: { "flow-c": "The flow is not published." } });

    const result = await harness.run({ targets });

    expect(result.error).toBeUndefined();
    expect(result.data?.delivered.map((delivered) => delivered.id)).toEqual(["session-b1", "session-b2"]);
    expect(result.data?.failure?.message).toBe("Could not hand off to Finance: The flow is not published.");
    expect(harness.handoffRows.map((row) => row.status)).toEqual(["delivered", "failed", "delivered"]);
  });

  it("tells the source chat what was handed off and what was not", async () => {
    const harness = build({ targetFlows, startFailures: { "flow-c": "The flow is not published." } });

    await harness.run({ targets });

    expect(harness.messages.map((message) => message.content)).toEqual([
      "Handed off to Legal, assigned to Olive; Privacy, assigned to Olive. Could not hand off to Finance: The flow is not published.",
    ]);
    expect(harness.outputs[0]!.fields[0]).toMatchObject({ key: "handoffs", value: "Legal → Olive\nPrivacy → Olive" });
  });

  it("sends only the failed target on a retry, and keeps the earlier deliveries on the step's record", async () => {
    const first = build({ targetFlows, startFailures: { "flow-c": "The flow is not published." } });
    await first.run({ targets });
    const retry = build({ targetFlows, existing: first.handoffRows });
    const recorded = {
      nodeId: "handoff-node",
      createdAt: new Date(1),
      fields: [...first.outputs[0]!.fields, { key: "slot_x_status", label: "x", type: "text", value: "approved" }],
    } as SessionStepOutput;

    const result = await retry.run({ targets, session: session({ caseId: "case-1" }), priorStepOutputs: [recorded] });

    expect(retry.starts.map((start) => start.flowId)).toEqual(["flow-c"]);
    expect(result.data?.failure).toBeNull();
    expect(retry.outputs[0]!.fields).toEqual([
      expect.objectContaining({ key: "handoffs", value: "Legal → Olive\nPrivacy → Olive\nFinance → Olive" }),
      expect.objectContaining({ key: "slot_x_status", value: "approved" }),
    ]);
  });

  it("retries the failed slot when another slot of the same flow was filled", async () => {
    const slotted = flow("flow-b", {
      acceptsHandoffsFrom: ["flow-a"],
      contributionSlots: ["finance", "legal"].map((key) => ({ key, label: key, sourceFlowIds: [], fields: [], required: true })),
    });
    const filled = {
      id: "filled",
      toFlowId: "flow-b",
      toSessionId: "endpoint",
      slot: "finance",
      status: "completed",
    } as SessionHandoff;
    const harness = build({
      targetFlows: { "flow-b": slotted },
      existing: [filled, { ...filled, id: "broken", slot: "legal", status: "failed", toSessionId: null }],
      endpointSessions: { endpoint: { id: "endpoint" } as Session },
    });

    await harness.run({
      session: session({ caseId: "case-1" }),
      targets: [to("flow-b", { slot: "finance" }), to("flow-b", { slot: "legal" })],
    });

    expect(harness.handoffRows.at(-1)).toMatchObject({ slot: "legal", status: "completed", toSessionId: "endpoint" });
  });

  it("still returns the delivered sessions when the source's record cannot be written", async () => {
    const harness = build({ targetFlows, recordFails: true });

    const result = await harness.run({ targets });

    expect(result.data?.delivered).toHaveLength(3);
    expect(result.data?.failure?.message).toBe("messages down");
  });

  it("still returns the delivered sessions when a waiting step cannot be settled", async () => {
    const harness = build({ targetFlows, settleFails: true });

    const result = await harness.run({ targets: [to("flow-b", { mode: "wait" })] });

    expect(result.data?.delivered).toHaveLength(1);
    expect(result.data?.failure?.message).toBe("settle down");
  });

  it("closes the session it had just started when the documents cannot be carried", async () => {
    const harness = build({ targetFlows, carryFailure: true });

    await harness.run({ targets: [to("flow-b")] });

    expect(harness.sessionPatches).toContainEqual({ id: "session-b1", patch: { status: "abandoned" } });
  });

  it("marks a handoff failed when it breaks after its session exists, so a retry sends it", async () => {
    const harness = build({ targetFlows, deliveryWriteFails: true });

    const result = await harness.run({ targets: [to("flow-b")] });

    expect(result.error).toBeDefined();
    expect(harness.handoffRows[0]!.status).toBe("failed");
  });

  it("marks a contribution failed when its outcome cannot be read", async () => {
    const slotted = flow("flow-b", {
      acceptsHandoffsFrom: ["flow-a"],
      contributionSlots: [{ key: "finance", label: "Finance", sourceFlowIds: [], fields: [], required: true }],
    });
    const harness = build({ targetFlows: { "flow-b": slotted }, approvalsFail: true });

    await harness.run({ targets: [to("flow-b", { slot: "finance" })] });

    expect(harness.handoffRows[0]!.status).toBe("failed");
  });
});
