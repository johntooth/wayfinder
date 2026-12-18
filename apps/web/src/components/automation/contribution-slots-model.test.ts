import { describe, expect, it } from "vitest";
import type { ContributionSlot } from "@wayfinder/domain";
import {
  addSlotField,
  emptySlotForm,
  keyFromLabel,
  setSlotDeadline,
  slotFormsFromSlots,
  slotsFromForms,
  toggleSlotSource,
} from "./contribution-slots-model";

const LEGAL: ContributionSlot = {
  key: "legal_review",
  label: "Legal review",
  sourceFlowIds: ["flow-a"],
  fields: [{ key: "clause", label: "Clause" }],
  required: true,
};

describe("keyFromLabel", () => {
  it("makes a lower-case key of letters, numbers and underscores", () => {
    expect(keyFromLabel("Legal review")).toBe("legal_review");
    expect(keyFromLabel("  Q3 – Finance (final)! ")).toBe("q3_finance_final");
  });

  it("returns an empty key when nothing usable remains", () => {
    expect(keyFromLabel("???")).toBe("");
  });
});

describe("slot forms", () => {
  it("reads saved slots back unchanged", () => {
    expect(slotsFromForms(slotFormsFromSlots([LEGAL]))).toEqual([LEGAL]);
  });

  it("derives the key of a new slot from its label", () => {
    const form = { ...emptySlotForm(), label: "Finance sign-off" };

    expect(slotsFromForms([form])[0]?.key).toBe("finance_sign_off");
  });

  it("keeps the key of a saved slot when its label is edited", () => {
    const [form] = slotFormsFromSlots([LEGAL]);

    expect(slotsFromForms([{ ...form!, label: "Legal sign-off" }])[0]?.key).toBe("legal_review");
  });

  it("starts a new slot as required with no fields", () => {
    expect(emptySlotForm()).toMatchObject({ required: true, fields: [], sourceFlowIds: [] });
  });

  it("derives a field key from its label and drops fields with no label", () => {
    const form = addSlotField({ ...emptySlotForm(), label: "Review" });
    const withLabel = { ...form, fields: [{ ...form.fields[0]!, label: "Risk rating" }, { key: "", label: "", saved: false }] };

    expect(slotsFromForms([withLabel])[0]?.fields).toEqual([{ key: "risk_rating", label: "Risk rating" }]);
  });

  it("toggles a source flow on and off", () => {
    const form = emptySlotForm();
    const added = toggleSlotSource(form, "flow-a");

    expect(added.sourceFlowIds).toEqual(["flow-a"]);
    expect(toggleSlotSource(added, "flow-a").sourceFlowIds).toEqual([]);
  });

  describe("deadline", () => {
    it("starts with no deadline", () => {
      expect(emptySlotForm().deadline).toBeNull();
      expect(slotsFromForms([{ ...emptySlotForm(), label: "Review" }])[0]).not.toHaveProperty("deadline");
    });

    it("reads a saved deadline back as an amount, a unit and where it counts from", () => {
      const [form] = slotFormsFromSlots([{ ...LEGAL, deadline: { spec: "3d", anchor: "flow_started" } }]);

      expect(form!.deadline).toEqual({ amount: "3", unit: "d", anchor: "flow_started" });
      expect(slotsFromForms([form!])[0]?.deadline).toEqual({ spec: "3d", anchor: "flow_started" });
    });

    it("turns a deadline on with a day's wait counted from when the step began waiting, and off again", () => {
      const on = setSlotDeadline(emptySlotForm(), true);

      expect(on.deadline).toEqual({ amount: "3", unit: "d", anchor: "node_reached" });
      expect(setSlotDeadline(on, false).deadline).toBeNull();
    });

    it("leaves the deadline out when the amount is blank", () => {
      const form = { ...setSlotDeadline({ ...emptySlotForm(), label: "Review" }, true), };
      form.deadline = { ...form.deadline!, amount: " " };

      expect(slotsFromForms([form])[0]).not.toHaveProperty("deadline");
    });
  });
});
