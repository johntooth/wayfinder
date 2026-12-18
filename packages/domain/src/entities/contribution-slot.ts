import type { SessionStatus } from "./session";
import type { SessionHandoff } from "./session-handoff";
import type { SessionSchedule } from "./session-schedule";
import type { StepOutputField } from "./session-step-output";

// What a contribution can say about the session it came from (ADR-076 §4).
// `missing` is only ever written by a join that released without it (H5).
export type ContributionStatus = "approved" | "rejected" | "failed" | "withdrawn" | "missing";

// A place on a receiving flow where one other flow's work lands (ADR-076 §1).
// Versioned with the flow and copied into each published snapshot.
export interface ContributionSlot {
  key: string;
  label: string;
  // The flows expected to fill it; empty accepts any flow that may hand off here.
  sourceFlowIds: string[];
  // The input values the slot carries, by the target's trigger input key.
  fields: Array<{ key: string; label: string }>;
  required: boolean;
  // How long a joining session waits for this slot before releasing without it
  // (ADR-076 §5). Absent means it waits for as long as it takes.
  deadline?: SlotDeadline;
}

// The scheduled node's fields, narrowed to what a wait needs: a relative
// duration counted from the session starting or from the join first holding it.
export interface SlotDeadline {
  spec: string;
  anchor: "flow_started" | "node_reached";
}

// What a reported contribution stores in `SessionHandoff.result`.
export interface ContributionResult {
  status: ContributionStatus;
  decidedByUserId: string | null;
  decidedAt: string | null;
}

export type SlotState = "waiting" | ContributionStatus;

export interface SlotStatus {
  key: string;
  label: string;
  required: boolean;
  state: SlotState;
  decidedByUserId: string | null;
  // What the slot is declared to carry, and what its contribution carried.
  declaredFields: Array<{ key: string; label: string }>;
  fields: Record<string, unknown>;
}

const SLOT_KEY_PATTERN = /^[A-Za-z0-9_]+$/;
const RELATIVE_DURATION_PATTERN = /^\d+\s*[mhdw]$/;

export const contributionSlotsOf = (
  slots: readonly ContributionSlot[] | undefined,
): ContributionSlot[] => [...(slots ?? [])];

export const validateContributionSlots = (slots: readonly ContributionSlot[]): string[] => {
  const problems: string[] = [];
  const seen = new Set<string>();
  slots.forEach((slot, index) => {
    const label = `Slot ${index + 1}`;
    if (!slot.key?.trim()) problems.push(`${label} has no key.`);
    else if (!SLOT_KEY_PATTERN.test(slot.key)) {
      problems.push(`${label} key "${slot.key}" must use letters, numbers and underscores only.`);
    } else if (seen.has(slot.key)) problems.push(`${label} repeats the key "${slot.key}".`);
    else seen.add(slot.key);

    if (!slot.label?.trim()) problems.push(`${label} has no label.`);

    if (slot.deadline) {
      if (!RELATIVE_DURATION_PATTERN.test(slot.deadline.spec.trim())) {
        problems.push(`${label} deadline "${slot.deadline.spec}" must be a number followed by m, h, d or w, such as 3d.`);
      }
      if (slot.deadline.anchor !== "flow_started" && slot.deadline.anchor !== "node_reached") {
        problems.push(`${label} deadline must count from when the session started or when it began waiting.`);
      }
    }

    const fieldKeys = new Set<string>();
    for (const field of slot.fields ?? []) {
      if (fieldKeys.has(field.key)) problems.push(`${label} repeats the field "${field.key}".`);
      fieldKeys.add(field.key);
    }
  });
  return problems;
};

// Approval steps that send changes back to a slot this flow does not declare.
export const unknownContributionTargets = (
  slots: readonly ContributionSlot[],
  nodes: ReadonlyArray<{ name: string; config: Record<string, unknown> }>,
): string[] => {
  const declared = new Set(slots.map((slot) => slot.key));
  return nodes.flatMap((node) => {
    const target = node.config.changesRequestedTarget as { kind?: string; slot?: string } | undefined;
    if (target?.kind !== "contribution" || declared.has(target.slot ?? "")) return [];
    return [`${node.name} sends changes back to the "${target.slot}" slot, which this flow does not declare.`];
  });
};

// A waiting step's implicit slot. Colons cannot appear in a declared key, so the
// two never collide, and the session is in it so two waiting steps of the same
// flow in one case stay apart under the unique index on (case, flow, slot).
export const waitSlotKey = (fromSessionId: string, fromNodeId: string): string =>
  `wait:${fromSessionId}:${fromNodeId}`;

const isActive = (handoff: SessionHandoff): boolean =>
  handoff.status !== "superseded" && handoff.status !== "failed";

const isResult = (value: unknown): value is ContributionResult =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as { status?: unknown }).status === "string";

export const contributionResultOf = (handoff: SessionHandoff): ContributionResult | null =>
  isResult(handoff.result) ? handoff.result : null;

// The newest active contribution to each slot decides its status, so a slot
// filled again after a change request reads as the new contribution (ADR-076 §6).
// `expired` names the slots whose deadline has passed: one still unfilled reads
// as `missing`, which releases the join with what has arrived (ADR-076 §5).
export const slotStatusesOf = (
  slots: readonly ContributionSlot[],
  handoffs: readonly SessionHandoff[],
  expired: ReadonlySet<string> = new Set(),
): SlotStatus[] =>
  slots.map((slot) => {
    const latest = handoffs
      .filter((handoff) => handoff.slot === slot.key && isActive(handoff))
      .sort((first, second) => second.createdAt.getTime() - first.createdAt.getTime())[0];
    const result = latest ? contributionResultOf(latest) : null;
    const declared = new Set(slot.fields.map((field) => field.key));
    const fields =
      result && latest
        ? Object.fromEntries(Object.entries(latest.inputs).filter(([key]) => declared.has(key)))
        : {};
    return {
      key: slot.key,
      label: slot.label,
      required: slot.required,
      state: result?.status ?? (expired.has(slot.key) ? "missing" : "waiting"),
      decidedByUserId: result?.decidedByUserId ?? null,
      declaredFields: slot.fields,
      fields,
    };
  });

export const JOIN_DEADLINE_PAYLOAD_KEY = "joinDeadlineSlot";

// The schedule a held session needs so the scheduler wakes it when a slot's
// time runs out. The slot rides in the payload, which is how the fire handler
// and `expiredJoinSlots` tell a join deadline from a scheduled node's.
export const joinDeadlineSchedule = (
  slot: ContributionSlot,
): { kind: "relative"; spec: string; anchor: SlotDeadline["anchor"]; payload: { joinDeadlineSlot: string } } | null =>
  slot.deadline
    ? { kind: "relative", spec: slot.deadline.spec, anchor: slot.deadline.anchor, payload: { [JOIN_DEADLINE_PAYLOAD_KEY]: slot.key } }
    : null;

export const expiredJoinSlots = (schedules: readonly SessionSchedule[], now: Date): Set<string> => {
  const expired = new Set<string>();
  for (const schedule of schedules) {
    const slot = schedule.payload[JOIN_DEADLINE_PAYLOAD_KEY];
    if (typeof slot !== "string" || schedule.status === "cancelled" || schedule.status === "failed") continue;
    if (schedule.nextFireAt.getTime() <= now.getTime()) expired.add(slot);
  }
  return expired;
};

export interface JoinState {
  released: boolean;
  awaiting: SlotStatus[];
}

// A required slot is filled once it has reported, whatever it reported: a
// rejection is an answer, and the flow routes on it (ADR-076 §5).
export const joinStateOf = (statuses: readonly SlotStatus[]): JoinState => {
  const awaiting = statuses.filter((status) => status.required && status.state === "waiting");
  return { released: awaiting.length === 0, awaiting };
};

// Where a slot's value is recorded among the joining step's output fields, so a
// branch rule, an approval subject, a template and a `contribution` source all
// read the same key.
export const contributionFieldKey = (slotKey: string, field: string): string => `slot_${slotKey}_${field}`;

// The slot's status as values a branch rule, an approval subject and a
// document template can read from a step's output (ADR-076 §4).
export const contributionStepFields = (statuses: readonly SlotStatus[]): StepOutputField[] =>
  statuses.flatMap((status) => {
    return [
      {
        key: contributionFieldKey(status.key, "status"),
        label: `${status.label} status`,
        type: "text" as const,
        value: status.state,
      },
      {
        key: contributionFieldKey(status.key, "decided_by"),
        label: `${status.label} decided by`,
        type: "text" as const,
        value: status.decidedByUserId ?? "",
      },
      ...status.declaredFields.map((field) => ({
        key: contributionFieldKey(status.key, field.key),
        label: `${status.label} ${field.label}`,
        type: "text" as const,
        value: status.fields[field.key] === undefined ? "" : String(status.fields[field.key]),
      })),
    ];
  });

export interface SessionOutcomeInput {
  status: SessionStatus;
  hasRunError: boolean;
  // The newest decided approval in the session, if any.
  latestDecision: {
    decision: string;
    decidedByUserId: string | null;
    decidedAt: string | null;
  } | null;
}

// How a session's end reads as a contribution. Null while it is still running:
// there is nothing to report yet.
export const contributionOutcomeOfSession = (
  input: SessionOutcomeInput,
): ContributionResult | null => {
  const decider = input.latestDecision
    ? {
        decidedByUserId: input.latestDecision.decidedByUserId,
        decidedAt: input.latestDecision.decidedAt,
      }
    : { decidedByUserId: null, decidedAt: null };
  if (input.status === "abandoned") return { status: "withdrawn", ...decider };
  if (input.status === "cancelled") return { status: "rejected", ...decider };
  if (input.status === "active") return input.hasRunError ? { status: "failed", ...decider } : null;
  if (input.latestDecision?.decision === "rejected") return { status: "rejected", ...decider };
  return { status: "approved", ...decider };
};

interface DecidedApproval {
  status: string;
  decidedAt: Date | null;
  decidedByUserId: string | null;
}

// The newest decision a session's approvals reached. Withdrawn and pending
// approvals did not decide anything; an approval with edits is an approval.
export const latestDecisionOf = (
  approvals: readonly DecidedApproval[],
): SessionOutcomeInput["latestDecision"] => {
  const decided = approvals
    .filter((approval) => approval.decidedAt !== null && approval.status !== "pending" && approval.status !== "withdrawn")
    .sort((first, second) => second.decidedAt!.getTime() - first.decidedAt!.getTime());
  const newest = decided[0];
  if (!newest) return null;
  return {
    decision: newest.status === "approved_with_edits" ? "approved" : newest.status,
    decidedByUserId: newest.decidedByUserId,
    decidedAt: newest.decidedAt!.toISOString(),
  };
};
