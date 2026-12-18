import { describe, expect, it, vi } from "vitest";
import { ok } from "@wayfinder/domain";
import type {
  GenerateObjectInput,
  ILanguageModel,
  SessionStepOutput,
  TemplateField,
  UnresolvedReference,
} from "@wayfinder/domain";
import { resolveFieldValues } from "./resolve-field-values";

const usage = {
  promptTokens: 1,
  completionTokens: 1,
  systemTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
};

const field = (key: string, label = key): TemplateField => ({
  key,
  label,
  type: "text",
  optional: false,
  raw: label,
});

const makeLanguageModel = (object: Record<string, string>): ILanguageModel & {
  lastInput: GenerateObjectInput | null;
} => {
  const ref = { lastInput: null as GenerateObjectInput | null };
  return {
    provider: "anthropic",
    generateObject: vi.fn().mockImplementation(async (input: GenerateObjectInput) => {
      ref.lastInput = input;
      return ok({ object, usage });
    }),
    streamText: vi.fn(),
    streamObject: vi.fn(),
    get lastInput() {
      return ref.lastInput;
    },
  } as unknown as ILanguageModel & { lastInput: GenerateObjectInput | null };
};

const stepOutput = (
  nodeId: string,
  fields: { key: string; value: string }[],
  createdAt: Date,
): SessionStepOutput => ({
  id: `${nodeId}-${createdAt.toISOString()}`,
  sessionId: "sess-1",
  flowId: "flow-1",
  nodeId,
  messageId: null,
  fields: fields.map((f) => ({ key: f.key, label: f.key, type: "text", value: f.value })),
  createdAt,
  updatedAt: createdAt,
});

const baseInput = {
  priorStepOutputs: [] as SessionStepOutput[],
  insights: [] as { key: string; value: string }[],
  transcript: "User: hello",
  contextDocs: [],
  instruction: "do the thing",
  purpose: "test",
};

describe("resolveFieldValues", () => {
  it("returns a literal value verbatim without calling the model", async () => {
    const model = makeLanguageModel({});
    const result = await resolveFieldValues(model, {
      ...baseInput,
      fields: [field("region")],
      valueSources: { region: { kind: "literal", value: "EU-West" } },
    });

    expect(result.error).toBeUndefined();
    expect(result.data).toEqual({ region: "EU-West" });
    expect(model.generateObject).not.toHaveBeenCalled();
  });

  it("reads a trigger_input from what the watch or webhook supplied, without calling the model", async () => {
    const model = makeLanguageModel({});
    const result = await resolveFieldValues(model, {
      ...baseInput,
      fields: [field("hearing"), field("day"), field("details")],
      valueSources: {
        hearing: { kind: "trigger_input", inputKey: "hearing_id" },
        day: { kind: "trigger_input", inputKey: "sitting_day" },
        details: { kind: "trigger_input", inputKey: "details" },
      },
      triggerInputs: { hearing_id: "H-123", sitting_day: 4, details: { room: "2S1" } },
    });

    expect(result.data).toEqual({ hearing: "H-123", day: "4", details: '{"room":"2S1"}' });
    expect(model.generateObject).not.toHaveBeenCalled();
  });

  it("blanks a trigger_input in a session that was started by hand", async () => {
    const model = makeLanguageModel({});
    const result = await resolveFieldValues(model, {
      ...baseInput,
      fields: [field("hearing")],
      valueSources: { hearing: { kind: "trigger_input", inputKey: "hearing_id" } },
    });

    expect(result.data).toEqual({ hearing: "" });
  });

  it("pulls a step_field value from the matching prior step output", async () => {
    const model = makeLanguageModel({});
    const result = await resolveFieldValues(model, {
      ...baseInput,
      priorStepOutputs: [
        stepOutput("node-2", [{ key: "vendor", value: "Acme" }], new Date("2026-01-01")),
      ],
      fields: [field("chosen_vendor")],
      valueSources: {
        chosen_vendor: { kind: "step_field", nodeId: "node-2", fieldKey: "vendor" },
      },
    });

    expect(result.data).toEqual({ chosen_vendor: "Acme" });
    expect(model.generateObject).not.toHaveBeenCalled();
  });

  it("uses the most recent output when a node has several", async () => {
    const model = makeLanguageModel({});
    const result = await resolveFieldValues(model, {
      ...baseInput,
      priorStepOutputs: [
        stepOutput("node-2", [{ key: "vendor", value: "Old" }], new Date("2026-01-01")),
        stepOutput("node-2", [{ key: "vendor", value: "New" }], new Date("2026-02-01")),
      ],
      fields: [field("chosen_vendor")],
      valueSources: {
        chosen_vendor: { kind: "step_field", nodeId: "node-2", fieldKey: "vendor" },
      },
    });

    expect(result.data).toEqual({ chosen_vendor: "New" });
  });

  it("blanks a step_field that cannot be found", async () => {
    const model = makeLanguageModel({});
    const result = await resolveFieldValues(model, {
      ...baseInput,
      fields: [field("chosen_vendor")],
      valueSources: {
        chosen_vendor: { kind: "step_field", nodeId: "missing", fieldKey: "vendor" },
      },
    });

    expect(result.data).toEqual({ chosen_vendor: "" });
  });

  it("reads a contribution from what the join recorded, without calling the model", async () => {
    const model = makeLanguageModel({});
    const result = await resolveFieldValues(model, {
      ...baseInput,
      fields: [field("budget"), field("verdict")],
      valueSources: {
        budget: { kind: "contribution", slot: "finance", fieldKey: "budget" },
        verdict: { kind: "contribution", slot: "finance", fieldKey: "status" },
      },
      priorStepOutputs: [
        stepOutput(
          "join",
          [
            { key: "slot_finance_budget", value: "10" },
            { key: "slot_finance_status", value: "approved" },
          ],
          new Date("2026-01-01"),
        ),
      ],
    });

    expect(result.data).toEqual({ budget: "10", verdict: "approved" });
    expect(model.generateObject).not.toHaveBeenCalled();
  });

  it("reads the newest recording of a contribution, and reports one that was never recorded", async () => {
    const model = makeLanguageModel({});
    const unresolved: UnresolvedReference[] = [];
    const result = await resolveFieldValues(model, {
      ...baseInput,
      fields: [field("a"), field("b")],
      valueSources: {
        a: { kind: "contribution", slot: "finance", fieldKey: "status" },
        b: { kind: "contribution", slot: "legal", fieldKey: "status" },
      },
      priorStepOutputs: [
        stepOutput("join", [{ key: "slot_finance_status", value: "waiting" }], new Date("2026-01-01")),
        stepOutput("join", [{ key: "slot_finance_status", value: "approved" }], new Date("2026-02-01")),
      ],
      onUnresolvedReference: (reference) => unresolved.push(reference),
    });

    expect(result.data).toEqual({ a: "approved", b: "" });
    expect(unresolved).toEqual([expect.objectContaining({ location: "b", source: "contribution" })]);
  });

  it("sends only ai fields to the model and merges all sources", async () => {
    const model = makeLanguageModel({ summary: "A summary" });
    const result = await resolveFieldValues(model, {
      ...baseInput,
      priorStepOutputs: [
        stepOutput("node-2", [{ key: "vendor", value: "Acme" }], new Date("2026-01-01")),
      ],
      fields: [field("region"), field("chosen_vendor"), field("summary")],
      valueSources: {
        region: { kind: "literal", value: "EU-West" },
        chosen_vendor: { kind: "step_field", nodeId: "node-2", fieldKey: "vendor" },
        summary: { kind: "ai" },
      },
    });

    expect(result.data).toEqual({
      region: "EU-West",
      chosen_vendor: "Acme",
      summary: "A summary",
    });
    expect(model.lastInput?.prompt).toContain('["summary"]');
    expect(model.lastInput?.prompt).not.toContain("region");
  });

  it("defaults a field with no value source to ai", async () => {
    const model = makeLanguageModel({ note: "auto" });
    const result = await resolveFieldValues(model, {
      ...baseInput,
      fields: [field("note")],
      valueSources: {},
    });

    expect(result.data).toEqual({ note: "auto" });
    expect(model.generateObject).toHaveBeenCalled();
  });

  it("omits a `none` field entirely and never calls the model", async () => {
    const model = makeLanguageModel({});
    const result = await resolveFieldValues(model, {
      ...baseInput,
      fields: [field("optional_note")],
      valueSources: { optional_note: { kind: "none" } },
    });

    expect(result.error).toBeUndefined();
    expect(result.data).toEqual({});
    expect("optional_note" in (result.data ?? {})).toBe(false);
    expect(model.generateObject).not.toHaveBeenCalled();
  });

  it("resolves `none` alongside ai and literal fields without sending it to the model", async () => {
    const model = makeLanguageModel({ summary: "A summary" });
    const result = await resolveFieldValues(model, {
      ...baseInput,
      fields: [field("region"), field("skipped"), field("summary")],
      valueSources: {
        region: { kind: "literal", value: "EU-West" },
        skipped: { kind: "none" },
        summary: { kind: "ai" },
      },
    });

    expect(result.data).toEqual({ region: "EU-West", summary: "A summary" });
    expect(model.lastInput?.prompt).not.toContain("skipped");
  });

  it("does not call the model when there are no fields", async () => {
    const model = makeLanguageModel({});
    const result = await resolveFieldValues(model, {
      ...baseInput,
      fields: [],
      valueSources: {},
    });

    expect(result.data).toEqual({});
    expect(model.generateObject).not.toHaveBeenCalled();
  });
});

describe("resolveFieldValues unresolved references", () => {
  it("reports a step_field whose step has produced no output, and still resolves blank", async () => {
    const reported: UnresolvedReference[] = [];
    const result = await resolveFieldValues(makeLanguageModel({}), {
      ...baseInput,
      fields: [field("vendor")],
      valueSources: { vendor: { kind: "step_field", nodeId: "node-9", fieldKey: "vendor" } },
      onUnresolvedReference: (reference) => reported.push(reference),
    });

    expect(result.data).toEqual({ vendor: "" });
    expect(reported).toEqual([
      expect.objectContaining({ source: "step_field", location: "vendor", referencedNodeId: "node-9" }),
    ]);
  });

  it("reports a step_field the step's output does not carry", async () => {
    const reported: UnresolvedReference[] = [];
    await resolveFieldValues(makeLanguageModel({}), {
      ...baseInput,
      priorStepOutputs: [stepOutput("node-2", [{ key: "other", value: "x" }], new Date("2026-01-01"))],
      fields: [field("vendor")],
      valueSources: { vendor: { kind: "step_field", nodeId: "node-2", fieldKey: "vendor" } },
      onUnresolvedReference: (reference) => reported.push(reference),
    });

    expect(reported).toHaveLength(1);
  });

  it("does not report a field that resolved to an empty value", async () => {
    const reported: UnresolvedReference[] = [];
    await resolveFieldValues(makeLanguageModel({}), {
      ...baseInput,
      priorStepOutputs: [stepOutput("node-2", [{ key: "vendor", value: "" }], new Date("2026-01-01"))],
      fields: [field("vendor")],
      valueSources: { vendor: { kind: "step_field", nodeId: "node-2", fieldKey: "vendor" } },
      onUnresolvedReference: (reference) => reported.push(reference),
    });

    expect(reported).toEqual([]);
  });

  it("reports a trigger_input the trigger did not supply, but not in a hand-started session", async () => {
    const reported: UnresolvedReference[] = [];
    const valueSources = { hearing: { kind: "trigger_input" as const, inputKey: "hearing_id" } };

    await resolveFieldValues(makeLanguageModel({}), {
      ...baseInput,
      fields: [field("hearing")],
      valueSources,
      onUnresolvedReference: (reference) => reported.push(reference),
    });
    expect(reported).toEqual([]);

    await resolveFieldValues(makeLanguageModel({}), {
      ...baseInput,
      fields: [field("hearing")],
      valueSources,
      triggerInputs: {},
      onUnresolvedReference: (reference) => reported.push(reference),
    });
    expect(reported).toEqual([
      expect.objectContaining({ source: "trigger_input", location: "hearing" }),
    ]);
  });
});
