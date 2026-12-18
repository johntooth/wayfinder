import { describe, expect, it } from "vitest";
import {
  buildFlowSnapshot,
  ok,
  type Case,
  type Flow,
  type FlowNode,
  type FlowVersion,
  type HandoffTarget,
  type NewSessionHandoff,
  type Session,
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
  existing?: SessionHandoff[];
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
  const messages: Array<{ content: string }> = [];
  const outputs: Array<{ fields: Array<{ key: string; value: string }> }> = [];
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
    },
    cases: {
      create: async (input) => {
        const created = { id: `case-${cases.length + 1}`, ...input, createdAt: new Date(0), updatedAt: new Date(0) } as Case;
        cases.push(created);
        return ok(created);
      },
    },
    handoffs: {
      listBySourceNode: async () => ok(handoffRows),
      create: async (input: NewSessionHandoff) => {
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
        sessionCounter += 1;
        return ok({
          started: true as const,
          session: { id: `session-b${sessionCounter}`, userId: input.runAsUserId, caseId: input.caseId } as Session,
        });
      },
    },
    languageModel: {} as never,
    sessionMessages: {
      create: async (message: { content: string }) => {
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

  const run = (config: { session?: Session; targets?: HandoffTarget[]; sourceFlow?: Flow }) =>
    useCase.execute({
      session: config.session ?? session(),
      flow: config.sourceFlow ?? flow("flow-a"),
      nodes: [],
      node: node(config.targets ?? [target()]),
      messages: [],
      priorStepOutputs: [],
    });

  return { run, handoffRows, updates, cases, sessionPatches, starts, audit, messages, outputs };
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
