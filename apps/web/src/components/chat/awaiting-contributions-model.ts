import type { SlotState } from "@wayfinder/domain";

interface JoinStatusView {
  released: boolean;
  slots: Array<{ key: string; label: string; required: boolean; state: SlotState }>;
}

export const slotStateLabel = (state: SlotState): string => `${state.charAt(0).toUpperCase()}${state.slice(1)}`;

const listInWords = (labels: string[]): string =>
  labels.length < 2 ? (labels[0] ?? "") : `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}`;

// What the banner on a held session says: which required slots have yet to
// report, and every slot's state (ADR-076 §3).
export const awaitingSummary = (status: JoinStatusView | null | undefined) => {
  if (!status || status.released) return null;
  const waiting = status.slots.filter((slot) => slot.required && slot.state === "waiting");
  return {
    message: `Waiting for ${listInWords(waiting.map((slot) => slot.label))} before this can start.`,
    slots: status.slots.map((slot) => ({
      key: slot.key,
      label: slot.label,
      state: slotStateLabel(slot.state),
      required: slot.required,
    })),
  };
};
