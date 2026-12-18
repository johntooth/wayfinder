import { describe, expect, it } from "vitest";
import {
  buildFlowSnapshot,
  ok,
  type ContributionSlot,
  type NewSessionSchedule,
  type SessionSchedule,
  type Flow,
  type FlowEdge,
  type FlowNode,
  type FlowVersion,
  type Session,
  type SessionHandoff,
  type SessionStepOutput,
} from "@wayfinder/domain";
import { EvaluateJoin } from "./evaluate-join";

const slot = (key: string, required = true): ContributionSlot => ({
  key,
  label: key,
  sourceFlowIds: [],
  fields: [{ key: "budget", label: "Budget" }],
  required,
});

const flow = (slots: ContributionSlot[]): Flow =>
  ({ id: "flow-b", name: "Sign-off", contextDocs: [], triggerInputs: [], acceptsHandoffsFrom: [], contributionSlots: slots }) as unknown as Flow;

const version = (slots: ContributionSlot[]): FlowVersion =>
  ({ id: "v1", flowId: "flow-b", snapshot: buildFlowSnapshot(flow(slots), [], []) }) as unknown as FlowVersion;

const nodeOf = (id: string): FlowNode => ({ id, flowId: "flow-b", type: "conversational", name: id, config: {} }) as FlowNode;

const edge = (from: string, to: string): FlowEdge => ({ fromNodeId: from, toNodeId: to }) as FlowEdge;

const contribution = (slotKey: string, status = "approved"): SessionHandoff =>
  ({
    id: `h-${slotKey}`,
    caseId: "case-1",
    fromSessionId: `from-${slotKey}`,
    toSessionId: "endpoint",
    toFlowId: "flow-b",
    slot: slotKey,
    mode: "continue",
    inputs: { budget: "10" },
    status: "completed",
    result: { status, decidedByUserId: "u1", decidedAt: null },
    createdAt: new Date(0),
  }) as unknown as SessionHandoff;

const build = (options: {
  slots?: ContributionSlot[];
  rows?: SessionHandoff[];
  session?: Partial<Session>;
  outputs?: SessionStepOutput[];
  schedules?: SessionSchedule[];
  now?: Date;
}) => {
  const created: NewSessionSchedule[] = [];
  const cancelled: string[] = [];
  const schedules = [...(options.schedules ?? [])];
  const written: Array<{ nodeId: string; fields: Array<{ key: string; value: string }> }> = [];
  const audit: Array<{ action: string; metadata?: Record<string, unknown> | null }> = [];
  const useCase = new EvaluateJoin({
    flowVersions: { getById: async () => ok(version(options.slots ?? [slot("finance"), slot("legal")])) },
    handoffs: { listByCase: async () => ok(options.rows ?? []) },
    sessionStepOutputs: {
      listBySession: async () => ok(options.outputs ?? []),
      create: async (output: { nodeId: string; fields: Array<{ key: string; value: string }> }) => {
        written.push(output);
        return ok({ id: "o" } as never);
      },
    },
    schedules: {
      listForSession: async () => ok(schedules),
      create: async (input: NewSessionSchedule) => {
        created.push(input);
        const row = { ...input, id: `s${created.length}`, status: "active", lastFiredAt: null, occurrenceCount: 0 } as unknown as SessionSchedule;
        schedules.push(row);
        return ok(row);
      },
      cancel: async (id: string) => {
        cancelled.push(id);
        return ok({} as SessionSchedule);
      },
    },
    clock: { now: () => options.now ?? new Date("2026-12-18T00:00:00.000Z") },
    auditLogger: { log: async (event: { action: string; metadata?: Record<string, unknown> | null }) => { audit.push(event); } },
  });
  const session = {
    id: "endpoint",
    flowId: "flow-b",
    userId: "assignee",
    origin: "handoff",
    caseId: "case-1",
    flowVersionId: "v1",
    currentNodeId: "first",
    ...options.session,
  } as Session;
  const graph = { nodes: [nodeOf("first"), nodeOf("second")], edges: [edge("first", "second")] };
  return { run: () => useCase.execute({ session, graph }), written, audit, created, cancelled };
};

describe("EvaluateJoin", () => {
  it("holds the first step while a required slot has not reported", async () => {
    const { run, written } = build({ rows: [contribution("finance")] });

    const result = await run();

    expect(result.data).toMatchObject({ held: true });
    expect(result.data!.held && result.data!.awaiting.map((entry) => entry.key)).toEqual(["legal"]);
    expect(written).toEqual([]);
  });

  it("releases once every required slot has reported, recording each slot's status where steps can read it", async () => {
    const { run, written, audit } = build({ rows: [contribution("finance"), contribution("legal", "rejected")] });

    const result = await run();

    expect(result.data).toEqual({ held: false });
    expect(written[0]!.nodeId).toBe("first");
    expect(written[0]!.fields.map((field) => [field.key, field.value])).toEqual([
      ["slot_finance_status", "approved"],
      ["slot_finance_decided_by", "u1"],
      ["slot_finance_budget", "10"],
      ["slot_legal_status", "rejected"],
      ["slot_legal_decided_by", "u1"],
      ["slot_legal_budget", "10"],
    ]);
    expect(audit.map((event) => event.action)).toEqual(["join.released"]);
    expect(audit[0]!.metadata).toMatchObject({ caseId: "case-1", filled: ["finance", "legal"], missing: [] });
  });

  it("does not wait on an optional slot", async () => {
    const { run } = build({ slots: [slot("finance"), slot("hr", false)], rows: [contribution("finance")] });

    expect((await run()).data).toEqual({ held: false });
  });

  it("does not release twice", async () => {
    const outputs = [
      { nodeId: "first", fields: [{ key: "slot_finance_status", value: "approved" }], createdAt: new Date(0) },
    ] as unknown as SessionStepOutput[];
    const { run, written } = build({ rows: [], outputs });

    expect((await run()).data).toEqual({ held: false });
    expect(written).toEqual([]);
  });

  it("holds nothing in a flow that declares no slots, or a session no handoff started, or past the first step", async () => {
    expect((await build({ slots: [] }).run()).data).toEqual({ held: false });
    expect((await build({ session: { origin: "manual" } }).run()).data).toEqual({ held: false });
    expect((await build({ session: { currentNodeId: "second" } }).run()).data).toEqual({ held: false });
  });

  it("reads only the contributions made to this session", async () => {
    const elsewhere = { ...contribution("finance"), toSessionId: "another-endpoint" } as SessionHandoff;
    const { run } = build({ slots: [slot("finance")], rows: [elsewhere] });

    expect((await run()).data).toMatchObject({ held: true });
  });

  describe("deadlines", () => {
    const timed = (key: string, anchor: "flow_started" | "node_reached" = "node_reached") => ({
      ...slot(key),
      deadline: { spec: "3d", anchor },
    });
    const due = (key: string, nextFireAt: string, id = `s-${key}`, status = "active") =>
      ({ id, payload: { joinDeadlineSlot: key }, nextFireAt: new Date(nextFireAt), status }) as unknown as SessionSchedule;

    it("schedules a wake-up for each slot with a deadline, once", async () => {
      const first = build({ slots: [timed("finance"), timed("legal", "flow_started")], session: { createdAt: new Date("2026-12-10T00:00:00.000Z") } });

      await first.run();
      await first.run();

      expect(first.created.map((entry) => [entry.payload, entry.nextFireAt.toISOString()])).toEqual([
        [{ joinDeadlineSlot: "finance" }, "2026-12-21T00:00:00.000Z"],
        [{ joinDeadlineSlot: "legal" }, "2026-12-13T00:00:00.000Z"],
      ]);
    });

    it("releases with a missing slot once its time has run out, and says so", async () => {
      const { run, written, audit } = build({
        slots: [timed("finance"), timed("legal")],
        rows: [contribution("finance")],
        schedules: [due("finance", "2026-12-21T00:00:00.000Z"), due("legal", "2026-12-17T00:00:00.000Z")],
      });

      const result = await run();

      expect(result.data).toEqual({ held: false });
      expect(written[0]!.fields.find((field) => field.key === "slot_legal_status")?.value).toBe("missing");
      expect(audit[0]!.metadata).toMatchObject({ filled: ["finance"], missing: ["legal"] });
    });

    it("keeps holding while the time has not run out", async () => {
      const { run } = build({
        slots: [timed("finance")],
        schedules: [due("finance", "2026-12-21T00:00:00.000Z")],
      });

      expect((await run()).data).toMatchObject({ held: true });
    });

    it("cancels the deadlines still waiting once the join releases", async () => {
      const { run, cancelled } = build({
        slots: [timed("finance"), timed("legal")],
        rows: [contribution("finance"), contribution("legal")],
        schedules: [due("finance", "2026-12-21T00:00:00.000Z"), due("legal", "2026-12-21T00:00:00.000Z", "s-legal")],
      });

      await run();

      expect(cancelled).toEqual(["s-finance", "s-legal"]);
    });
  });

  describe("after a change request", () => {
    it("holds again when a contribution was replaced since the join released", async () => {
      const replaced = { ...contribution("finance"), status: "superseded", updatedAt: new Date("2026-12-18T00:00:00.000Z") } as SessionHandoff;
      const outputs = [
        { nodeId: "first", fields: [{ key: "slot_finance_status", value: "approved" }], createdAt: new Date("2026-12-17T00:00:00.000Z") },
      ] as unknown as SessionStepOutput[];
      const { run, written } = build({ slots: [slot("finance")], rows: [replaced], outputs });

      expect((await run()).data).toMatchObject({ held: true });
      expect(written).toEqual([]);
    });

    it("releases again, with the new contribution, once it arrives", async () => {
      const replaced = { ...contribution("finance"), id: "old", status: "superseded", updatedAt: new Date("2026-12-18T00:00:00.000Z") } as SessionHandoff;
      const outputs = [
        { nodeId: "first", fields: [{ key: "slot_finance_status", value: "approved" }], createdAt: new Date("2026-12-17T00:00:00.000Z") },
      ] as unknown as SessionStepOutput[];
      const { run, written } = build({ slots: [slot("finance")], rows: [replaced, { ...contribution("finance"), id: "new", createdAt: new Date("2026-12-19T00:00:00.000Z") } as SessionHandoff], outputs });

      expect((await run()).data).toEqual({ held: false });
      expect(written).toHaveLength(1);
    });
  });
});
