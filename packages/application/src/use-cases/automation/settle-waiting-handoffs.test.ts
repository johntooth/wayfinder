import { describe, expect, it } from "vitest";
import { ok, type Approval, type Session, type SessionHandoff, type SessionHandoffUpdate } from "@wayfinder/domain";
import { SettleWaitingHandoffs } from "./settle-waiting-handoffs";

const waitRow = (overrides: Partial<SessionHandoff> = {}): SessionHandoff => ({
  id: "h1",
  caseId: "case-1",
  fromSessionId: "source",
  fromNodeId: "node",
  toSessionId: "target-1",
  toFlowId: "flow-b",
  toFlowVersionId: "v",
  slot: "wait:source:node",
  mode: "wait",
  inputs: {},
  inputsSha256: "in",
  status: "delivered",
  result: null,
  resultSha256: null,
  carriedDocuments: [],
  createdAt: new Date(0),
  updatedAt: new Date(0),
  ...overrides,
});

const targetSession = (overrides: Partial<Session> = {}): Session =>
  ({ id: "target-1", status: "active", runError: null, ...overrides }) as Session;

const decided = (status: string, decidedBy = "approver-1"): Approval =>
  ({ status, decidedAt: new Date("2026-12-17T00:00:00.000Z"), decidedByUserId: decidedBy }) as Approval;

const build = (options: {
  rows: SessionHandoff[];
  sessions?: Record<string, Session>;
  approvals?: Record<string, Approval[]>;
  priorOutputs?: Array<{ nodeId: string; fields: Array<{ key: string }> }>;
}) => {
  const updates: Array<{ id: string; patch: SessionHandoffUpdate }> = [];
  const outputs: Array<{ nodeId: string; fields: Array<{ key: string; value: string }> }> = [];
  const audit: Array<{ action: string; metadata?: Record<string, unknown> | null }> = [];
  const useCase = new SettleWaitingHandoffs({
    handoffs: {
      listBySourceNode: async () => ok(options.rows),
      update: async (id: string, patch: SessionHandoffUpdate) => {
        updates.push({ id, patch });
        const row = options.rows.find((candidate) => candidate.id === id)!;
        Object.assign(row, patch);
        return ok(row);
      },
    },
    sessions: { findById: async (id: string) => ok(options.sessions?.[id] ?? null) },
    approvals: { listBySession: async (id: string) => ok(options.approvals?.[id] ?? []) },
    flows: { findById: async (id: string) => ok({ id, name: `Name of ${id}` } as never) },
    sessionStepOutputs: {
      create: async (output: { nodeId: string; fields: Array<{ key: string; value: string }> }) => {
        outputs.push(output);
        return ok({ id: "output" } as never);
      },
    },
    auditLogger: { log: async (event: { action: string; metadata?: Record<string, unknown> | null }) => { audit.push(event); } },
    sha256Hex: (input: string) => `sha(${input.length})`,
  });
  const run = () =>
    useCase.execute({
      session: { id: "source", userId: "operator" } as Session,
      node: { id: "node", name: "Hand off" } as never,
      priorStepOutputs: (options.priorOutputs ?? []) as never,
    });
  return { run, updates, outputs, audit };
};

describe("SettleWaitingHandoffs", () => {
  it("keeps waiting while a target is still running", async () => {
    const { run, updates, outputs } = build({ rows: [waitRow()], sessions: { "target-1": targetSession() } });

    const result = await run();

    expect(result.data).toEqual({ released: false, waiting: 1 });
    expect(updates).toEqual([]);
    expect(outputs).toEqual([]);
  });

  it("records a finished target's outcome and decider on its handoff, and releases once all have reported", async () => {
    const { run, updates, outputs, audit } = build({
      rows: [waitRow()],
      sessions: { "target-1": targetSession({ status: "complete" }) },
      approvals: { "target-1": [decided("approved")] },
    });

    const result = await run();

    expect(result.data).toEqual({ released: true, waiting: 0 });
    expect(updates[0]!.patch).toMatchObject({
      status: "completed",
      result: { status: "approved", decidedByUserId: "approver-1" },
    });
    expect(updates[0]!.patch.resultSha256).toMatch(/^sha\(/);
    expect(audit.map((event) => event.action)).toEqual(["contribution.received", "join.released"]);
    expect(outputs[0]!.nodeId).toBe("node");
    expect(outputs[0]!.fields.map((field) => [field.key, field.value])).toEqual([
      ["slot_flow-b_status", "approved"],
      ["slot_flow-b_decided_by", "approver-1"],
    ]);
  });

  it("waits for every target, and reports a target that was rejected as an answer", async () => {
    const rows = [waitRow(), waitRow({ id: "h2", toSessionId: "target-2", toFlowId: "flow-c" })];
    const { run } = build({
      rows,
      sessions: { "target-1": targetSession({ status: "cancelled" }), "target-2": targetSession({ id: "target-2" }) },
    });

    const first = await run();

    expect(first.data).toEqual({ released: false, waiting: 1 });
    expect(rows[0]!.result).toMatchObject({ status: "rejected" });
  });

  it("reads a target whose run failed as failed", async () => {
    const { run, updates } = build({
      rows: [waitRow()],
      sessions: { "target-1": targetSession({ runError: { nodeId: "n" } as never }) },
    });

    await run();

    expect(updates[0]!.patch.result).toMatchObject({ status: "failed" });
  });

  it("does not record the outcome twice, nor write the joined output twice, when run again", async () => {
    const { run, updates, outputs } = build({
      rows: [waitRow({ status: "completed", result: { status: "approved", decidedByUserId: null, decidedAt: null } })],
      priorOutputs: [{ nodeId: "node", fields: [{ key: "slot_flow-b_status" }] }],
    });

    const result = await run();

    expect(result.data).toEqual({ released: true, waiting: 0 });
    expect(updates).toEqual([]);
    expect(outputs).toEqual([]);
  });

  it("ignores handoffs that continued rather than waited, and ones that failed to start", async () => {
    const { run } = build({
      rows: [waitRow({ mode: "continue", slot: null }), waitRow({ id: "h3", status: "failed", toSessionId: null })],
    });

    expect((await run()).data).toEqual({ released: true, waiting: 0 });
  });
});
