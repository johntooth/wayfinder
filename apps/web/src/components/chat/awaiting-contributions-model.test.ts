import { describe, expect, it } from "vitest";
import type { SlotState } from "@wayfinder/domain";
import { awaitingSummary, slotStateLabel } from "./awaiting-contributions-model";

const slot = (key: string, state: SlotState, required = true) => ({
  key,
  label: key === "legal" ? "Legal review" : "Finance",
  required,
  state,
});

describe("awaitingSummary", () => {
  it("says nothing once the join has released", () => {
    expect(awaitingSummary({ released: true, slots: [slot("legal", "approved")] })).toBeNull();
  });

  it("names the required slots still waiting", () => {
    const summary = awaitingSummary({
      released: false,
      slots: [slot("legal", "waiting"), slot("finance", "approved")],
    });

    expect(summary).toEqual({
      message: "Waiting for Legal review before this can start.",
      slots: [
        { key: "legal", label: "Legal review", state: "Waiting", required: true },
        { key: "finance", label: "Finance", state: "Approved", required: true },
      ],
    });
  });

  it("joins several waiting slots in plain words", () => {
    const summary = awaitingSummary({
      released: false,
      slots: [slot("legal", "waiting"), slot("finance", "waiting")],
    });

    expect(summary?.message).toBe("Waiting for Legal review and Finance before this can start.");
  });

  it("returns nothing when there is no join", () => {
    expect(awaitingSummary(null)).toBeNull();
  });
});

describe("slotStateLabel", () => {
  it("reads each state in plain words", () => {
    expect(slotStateLabel("waiting")).toBe("Waiting");
    expect(slotStateLabel("withdrawn")).toBe("Withdrawn");
    expect(slotStateLabel("missing")).toBe("Missing");
  });
});
