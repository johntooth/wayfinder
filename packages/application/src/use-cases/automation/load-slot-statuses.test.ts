import { describe, expect, it } from "vitest";
import { buildFlowSnapshot, ok, type ContributionSlot, type Flow, type SessionHandoff, type SessionSchedule } from "@wayfinder/domain";
import { LoadSlotStatuses } from "./load-slot-statuses";

const slot = (key: string, deadline = false): ContributionSlot => ({
  key,
  label: key,
  sourceFlowIds: [],
  fields: [],
  required: true,
  ...(deadline ? { deadline: { spec: "1d", anchor: "node_reached" as const } } : {}),
});

const snapshotOf = (slots: ContributionSlot[]) =>
  buildFlowSnapshot({ id: "f", name: "F", contextDocs: [], triggerInputs: [], acceptsHandoffsFrom: [], contributionSlots: slots } as unknown as Flow, [], []);

const build = (options: { session?: object | null; slots?: ContributionSlot[]; rows?: SessionHandoff[]; schedules?: SessionSchedule[] }) =>
  new LoadSlotStatuses({
    sessions: { findById: async () => ok(options.session === undefined ? { id: "s", caseId: "case-1", flowVersionId: "v1" } : options.session) as never },
    flowVersions: { getById: async () => ok({ snapshot: snapshotOf(options.slots ?? [slot("legal")]) } as never) },
    handoffs: { listByCase: async () => ok(options.rows ?? []) },
    schedules: { listForSession: async () => ok(options.schedules ?? []) },
    clock: { now: () => new Date("2026-12-20T00:00:00.000Z") },
  });

describe("LoadSlotStatuses", () => {
  it("reads each slot's state from the case's handoffs to the session", async () => {
    const rows = [
      { toSessionId: "s", slot: "legal", status: "completed", result: { status: "approved", decidedByUserId: "u", decidedAt: null }, inputs: {}, createdAt: new Date(0) },
      { toSessionId: "other", slot: "legal", status: "completed", result: { status: "rejected" }, inputs: {}, createdAt: new Date(1) },
    ] as unknown as SessionHandoff[];

    const result = await build({ rows }).execute("s");

    expect(result.data?.map((status) => [status.key, status.state])).toEqual([["legal", "approved"]]);
  });

  it("reads a slot whose time has run out as missing", async () => {
    const schedules = [
      { status: "completed", payload: { joinDeadlineSlot: "legal" }, nextFireAt: new Date("2026-12-19T00:00:00.000Z") },
    ] as unknown as SessionSchedule[];

    const result = await build({ slots: [slot("legal", true)], schedules }).execute("s");

    expect(result.data?.[0]?.state).toBe("missing");
  });

  it("has no statuses for a session outside a case", async () => {
    expect((await build({ session: { id: "s", caseId: null, flowVersionId: "v1" } }).execute("s")).data).toEqual([]);
    expect((await build({ session: null }).execute("s")).data).toEqual([]);
  });
});
