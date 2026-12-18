import { describe, expect, it } from "vitest";
import type { SessionSchedule } from "./session-schedule";
import {
  contributionOutcomeOfSession,
  expiredJoinSlots,
  joinDeadlineSchedule,
  contributionStepFields,
  joinStateOf,
  latestDecisionOf,
  slotStatusesOf,
  unknownContributionTargets,
  validateContributionSlots,
  waitSlotKey,
  type ContributionSlot,
} from "./contribution-slot";
import type { SessionHandoff } from "./session-handoff";

const slot = (overrides: Partial<ContributionSlot> = {}): ContributionSlot => ({
  key: "finance",
  label: "Finance",
  sourceFlowIds: [],
  fields: [{ key: "budget", label: "Budget" }],
  required: true,
  ...overrides,
});

const contribution = (overrides: Partial<SessionHandoff> = {}): SessionHandoff => ({
  id: "h1",
  caseId: "case-1",
  fromSessionId: "finance-session",
  fromNodeId: "n",
  toSessionId: "endpoint",
  toFlowId: "flow-endpoint",
  toFlowVersionId: "v",
  slot: "finance",
  mode: "continue",
  inputs: { budget: "10" },
  inputsSha256: "in",
  status: "completed",
  result: { status: "approved", decidedByUserId: "u1", decidedAt: "2026-12-17T00:00:00.000Z" },
  resultSha256: "out",
  carriedDocuments: [],
  createdAt: new Date(0),
  updatedAt: new Date(0),
  ...overrides,
});

describe("validateContributionSlots", () => {
  it("accepts well-formed slots", () => {
    expect(validateContributionSlots([slot(), slot({ key: "legal", label: "Legal" })])).toEqual([]);
  });

  it("refuses a slot with no key or label, a duplicate key, or a key that is not a plain identifier", () => {
    expect(validateContributionSlots([slot({ key: "" })])).toContain("Slot 1 has no key.");
    expect(validateContributionSlots([slot({ label: " " })])).toContain("Slot 1 has no label.");
    expect(validateContributionSlots([slot(), slot()])).toContain('Slot 2 repeats the key "finance".');
    expect(validateContributionSlots([slot({ key: "has space" })])).toContain(
      'Slot 1 key "has space" must use letters, numbers and underscores only.',
    );
  });

  it("refuses a repeated field key, and a declared key cannot collide with an implicit wait key", () => {
    expect(validateContributionSlots([slot({ key: "wait_x" })])).toEqual([]);
    expect(validateContributionSlots([slot({ fields: [{ key: "a", label: "A" }, { key: "a", label: "A2" }] })])).toContain(
      'Slot 1 repeats the field "a".',
    );
  });
});

describe("slotStatusesOf", () => {
  it("reads a slot with no contribution as waiting", () => {
    expect(slotStatusesOf([slot()], [])).toEqual([
      {
        key: "finance",
        label: "Finance",
        required: true,
        state: "waiting",
        decidedByUserId: null,
        declaredFields: [{ key: "budget", label: "Budget" }],
        fields: {},
      },
    ]);
  });

  it("reads a slot from its active contribution's result, with who decided it and the fields it carried", () => {
    const [status] = slotStatusesOf([slot()], [contribution()]);

    expect(status).toMatchObject({ state: "approved", decidedByUserId: "u1", fields: { budget: "10" } });
  });

  it("reads a slot whose contribution has not reported as waiting", () => {
    const [status] = slotStatusesOf([slot()], [contribution({ result: null, status: "delivered" })]);

    expect(status!.state).toBe("waiting");
  });

  it("ignores superseded and failed contributions, and the contribution of another slot", () => {
    const rows = [
      contribution({ id: "old", status: "superseded", result: { status: "rejected", decidedByUserId: null, decidedAt: null } }),
      contribution({ id: "bad", status: "failed", result: null }),
      contribution({ id: "other", slot: "legal" }),
    ];

    expect(slotStatusesOf([slot()], rows)[0]!.state).toBe("waiting");
  });

  it("takes the latest active contribution when a slot has been filled again", () => {
    const rows = [
      contribution({ id: "first", createdAt: new Date(1), result: { status: "rejected", decidedByUserId: null, decidedAt: null } }),
      contribution({ id: "second", createdAt: new Date(2) }),
    ];

    expect(slotStatusesOf([slot()], rows)[0]!.state).toBe("approved");
  });
});

describe("joinStateOf", () => {
  it("is released once every required slot has reported, whatever it reported", () => {
    const statuses = slotStatusesOf(
      [slot(), slot({ key: "legal", label: "Legal" })],
      [
        contribution(),
        contribution({ id: "h2", slot: "legal", result: { status: "rejected", decidedByUserId: "u2", decidedAt: null } }),
      ],
    );

    expect(joinStateOf(statuses)).toEqual({ released: true, awaiting: [] });
  });

  it("keeps waiting on a required slot that has not reported", () => {
    const statuses = slotStatusesOf([slot(), slot({ key: "legal", label: "Legal" })], [contribution()]);

    expect(joinStateOf(statuses).released).toBe(false);
    expect(joinStateOf(statuses).awaiting.map((entry) => entry.key)).toEqual(["legal"]);
  });

  it("does not wait on an optional slot", () => {
    const statuses = slotStatusesOf([slot(), slot({ key: "hr", label: "HR", required: false })], [contribution()]);

    expect(joinStateOf(statuses).released).toBe(true);
  });

  it("is released for a flow that declares no slots", () => {
    expect(joinStateOf([])).toEqual({ released: true, awaiting: [] });
  });
});

describe("contributionStepFields", () => {
  it("exposes each slot's status, decider and carried fields under the slot's name", () => {
    const fields = contributionStepFields(slotStatusesOf([slot()], [contribution()]));

    expect(fields.map((field) => [field.key, field.value])).toEqual([
      ["slot_finance_status", "approved"],
      ["slot_finance_decided_by", "u1"],
      ["slot_finance_budget", "10"],
    ]);
  });

  it("states a slot that has not reported as waiting, with no decider", () => {
    const fields = contributionStepFields(slotStatusesOf([slot()], []));

    expect(fields.map((field) => [field.key, field.value])).toEqual([
      ["slot_finance_status", "waiting"],
      ["slot_finance_decided_by", ""],
      ["slot_finance_budget", ""],
    ]);
  });
});

describe("contributionOutcomeOfSession", () => {
  const outcome = (status: string, extra: Partial<Parameters<typeof contributionOutcomeOfSession>[0]> = {}) =>
    contributionOutcomeOfSession({ status: status as never, hasRunError: false, latestDecision: null, ...extra });

  it("reads a completed session as approved, with the latest decision's decider", () => {
    expect(outcome("complete", { latestDecision: { decision: "approved", decidedByUserId: "u9", decidedAt: "t" } })).toEqual({
      status: "approved",
      decidedByUserId: "u9",
      decidedAt: "t",
    });
  });

  it("reads a session closed after a rejection as rejected", () => {
    expect(outcome("cancelled")?.status).toBe("rejected");
  });

  it("reads a discarded session as withdrawn and a failed run as failed", () => {
    expect(outcome("abandoned")?.status).toBe("withdrawn");
    expect(outcome("active", { hasRunError: true })?.status).toBe("failed");
  });

  it("has no outcome for a session still running", () => {
    expect(outcome("active")).toBeNull();
  });

  it("reads a rejected final decision as rejected even on a completed session", () => {
    expect(outcome("complete", { latestDecision: { decision: "rejected", decidedByUserId: "u1", decidedAt: null } })?.status).toBe(
      "rejected",
    );
  });
});

describe("waitSlotKey", () => {
  it("names a waiting step's implicit slot by the session and step, so two waiting steps never collide", () => {
    expect(waitSlotKey("s1", "n1")).toBe("wait:s1:n1");
    expect(waitSlotKey("s1", "n1")).not.toBe(waitSlotKey("s2", "n1"));
  });
});

describe("latestDecisionOf", () => {
  const approval = (status: string, decidedAt: string | null, decidedByUserId: string | null = "u1") => ({
    status: status as never,
    decidedAt: decidedAt ? new Date(decidedAt) : null,
    decidedByUserId,
  });

  it("is the newest decided approval, ignoring any still pending or withdrawn", () => {
    const decision = latestDecisionOf([
      approval("approved", "2026-12-01T00:00:00.000Z", "early"),
      approval("changes_requested", "2026-12-03T00:00:00.000Z", "late"),
      approval("pending", null),
      approval("withdrawn", "2026-12-05T00:00:00.000Z"),
    ]);

    expect(decision).toEqual({ decision: "changes_requested", decidedByUserId: "late", decidedAt: "2026-12-03T00:00:00.000Z" });
  });

  it("is nothing when no approval has been decided", () => {
    expect(latestDecisionOf([approval("pending", null)])).toBeNull();
    expect(latestDecisionOf([])).toBeNull();
  });

  it("counts an approval with edits as an approval", () => {
    expect(latestDecisionOf([approval("approved_with_edits", "2026-12-01T00:00:00.000Z")])?.decision).toBe("approved");
  });
});

const deadlineSchedule = (overrides: Partial<SessionSchedule> = {}): SessionSchedule => ({
  id: "s1",
  sessionId: "endpoint",
  flowId: "flow-endpoint",
  nodeId: "entry",
  kind: "relative",
  spec: "3d",
  recurring: false,
  nextFireAt: new Date("2026-12-20T00:00:00.000Z"),
  lastFiredAt: null,
  occurrenceCount: 0,
  maxOccurrences: null,
  status: "active",
  payload: { joinDeadlineSlot: "finance" },
  createdAt: new Date(0),
  updatedAt: new Date(0),
  ...overrides,
});

describe("slot deadlines", () => {
  it("accepts a relative duration and an anchor, and refuses anything else", () => {
    const good = slot({ deadline: { spec: "3d", anchor: "flow_started" } });
    const bad = slot({ key: "legal", deadline: { spec: "soon", anchor: "node_reached" } });
    const oddAnchor = slot({ key: "hr", deadline: { spec: "2h", anchor: "step_field" as never } });

    expect(validateContributionSlots([good])).toEqual([]);
    expect(validateContributionSlots([bad])).toEqual([
      'Slot 1 deadline "soon" must be a number followed by m, h, d or w, such as 3d.',
    ]);
    expect(validateContributionSlots([oddAnchor])).toEqual([
      "Slot 1 deadline must count from when the session started or when it began waiting.",
    ]);
  });

  it("builds the schedule a held session needs for a slot deadline", () => {
    const withDeadline = slot({ deadline: { spec: "3d", anchor: "node_reached" } });

    expect(joinDeadlineSchedule(withDeadline)).toEqual({
      kind: "relative",
      spec: "3d",
      anchor: "node_reached",
      payload: { joinDeadlineSlot: "finance" },
    });
    expect(joinDeadlineSchedule(slot())).toBeNull();
  });

  it("reads which slots have run out of time from the session's schedules", () => {
    const now = new Date("2026-12-21T00:00:00.000Z");
    const schedules = [
      deadlineSchedule(),
      deadlineSchedule({ id: "s2", payload: { joinDeadlineSlot: "legal" }, nextFireAt: new Date("2026-12-25T00:00:00.000Z") }),
      deadlineSchedule({ id: "s3", payload: { joinDeadlineSlot: "hr" }, status: "cancelled" }),
      deadlineSchedule({ id: "s4", payload: {} }),
    ];

    expect([...expiredJoinSlots(schedules, now)]).toEqual(["finance"]);
  });

  it("marks an unfilled slot whose time has run out as missing, and releases the join", () => {
    const statuses = slotStatusesOf([slot()], [], new Set(["finance"]));

    expect(statuses[0]?.state).toBe("missing");
    expect(joinStateOf(statuses).released).toBe(true);
    expect(contributionStepFields(statuses).find((field) => field.key === "slot_finance_status")?.value).toBe("missing");
  });

  it("keeps a slot that reported in time as reported", () => {
    const statuses = slotStatusesOf([slot()], [contribution()], new Set(["finance"]));

    expect(statuses[0]?.state).toBe("approved");
  });
});

describe("unknownContributionTargets", () => {
  const approval = (name: string, target: unknown) => ({ name, config: { changesRequestedTarget: target } });

  it("names an approval step whose target slot the flow does not declare", () => {
    expect(
      unknownContributionTargets([slot()], [approval("Sign-off", { kind: "contribution", slot: "legal" })]),
    ).toEqual(['Sign-off sends changes back to the "legal" slot, which this flow does not declare.']);
  });

  it("accepts declared slots and other targets", () => {
    expect(
      unknownContributionTargets(
        [slot()],
        [approval("A", { kind: "contribution", slot: "finance" }), approval("B", { kind: "step", nodeId: "n" }), { name: "C", config: {} }],
      ),
    ).toEqual([]);
  });
});
