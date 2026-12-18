import type { ContributionSlot } from "@wayfinder/domain";

// `saved` marks keys that already exist, so editing a label never renames a key
// that flows, handoff steps and past sessions already point at.
export interface SlotFieldForm {
  key: string;
  label: string;
  saved: boolean;
}

export interface SlotForm {
  key: string;
  label: string;
  sourceFlowIds: string[];
  fields: SlotFieldForm[];
  required: boolean;
  saved: boolean;
}

export const keyFromLabel = (label: string): string =>
  label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");

export const emptySlotForm = (): SlotForm => ({
  key: "",
  label: "",
  sourceFlowIds: [],
  fields: [],
  required: true,
  saved: false,
});

export const slotFormsFromSlots = (slots: readonly ContributionSlot[]): SlotForm[] =>
  slots.map((slot) => ({
    key: slot.key,
    label: slot.label,
    sourceFlowIds: [...slot.sourceFlowIds],
    fields: slot.fields.map((field) => ({ ...field, saved: true })),
    required: slot.required,
    saved: true,
  }));

export const addSlotField = (form: SlotForm): SlotForm => ({
  ...form,
  fields: [...form.fields, { key: "", label: "", saved: false }],
});

export const toggleSlotSource = (form: SlotForm, flowId: string): SlotForm => ({
  ...form,
  sourceFlowIds: form.sourceFlowIds.includes(flowId)
    ? form.sourceFlowIds.filter((candidate) => candidate !== flowId)
    : [...form.sourceFlowIds, flowId],
});

export const slotsFromForms = (forms: readonly SlotForm[]): ContributionSlot[] =>
  forms.map((form) => ({
    key: form.saved ? form.key : keyFromLabel(form.label),
    label: form.label.trim(),
    sourceFlowIds: form.sourceFlowIds,
    fields: form.fields
      .filter((field) => field.label.trim() !== "")
      .map((field) => ({ key: field.saved ? field.key : keyFromLabel(field.label), label: field.label.trim() })),
    required: form.required,
  }));
