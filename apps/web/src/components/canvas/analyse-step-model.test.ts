import { describe, expect, it } from "vitest";
import {
  analyseConfigFromForm,
  analyseFormFromConfig,
  analyseSubtitle,
  emptyAnalyseForm,
  type AnalyseForm,
} from "./analyse-step-model";

const filled = (overrides: Partial<AnalyseForm> = {}): AnalyseForm => ({
  ...emptyAnalyseForm(),
  fields: [
    { label: "Supplier name", type: "text", optional: false, options: [], instruction: "The supplier's legal name.", locked: false },
  ],
  rules: [{ id: "", description: "States an ABN", severity: "high" }],
  ...overrides,
});

describe("analyseFormFromConfig", () => {
  it("opens an unconfigured step on one blank field and one blank rule", () => {
    const form = analyseFormFromConfig({});

    expect(form.fields).toHaveLength(1);
    expect(form.rules).toEqual([{ id: "", description: "", severity: "medium" }]);
    expect(form.documentStepIds).toEqual([]);
    expect(form.reviewThresholdPercent).toBe("70");
  });

  it("reads every setting back from a saved config", () => {
    const form = analyseFormFromConfig({
      documentSteps: ["node-1"],
      fields: [{ label: "Supplier name", annotation: "Supplier name (text)", instruction: "The legal name.", doneWhen: null }],
      rules: [{ id: "has_abn", description: "States an ABN", severity: "low" }],
      instruction: "Read the schedule first.",
      reviewThreshold: 0.85,
    });

    expect(form.documentStepIds).toEqual(["node-1"]);
    expect(form.fields[0]).toMatchObject({ label: "Supplier name", instruction: "The legal name." });
    expect(form.rules).toEqual([{ id: "has_abn", description: "States an ABN", severity: "low" }]);
    expect(form.instruction).toBe("Read the schedule first.");
    expect(form.reviewThresholdPercent).toBe("85");
  });
});

describe("analyseConfigFromForm", () => {
  it("builds every config setting the panel offers", () => {
    const result = analyseConfigFromForm(
      filled({ documentStepIds: ["node-1"], instruction: " Read the schedule first. ", reviewThresholdPercent: "85" }),
    );

    expect(result.problems).toEqual([]);
    expect(result.config).toMatchObject({
      documentSteps: ["node-1"],
      instruction: "Read the schedule first.",
      reviewThreshold: 0.85,
      rules: [{ id: "states_an_abn", description: "States an ABN", severity: "high" }],
    });
    expect(result.config.fields).toHaveLength(1);
  });

  it("keeps a saved rule's id when its wording changes, so earlier verdicts stay attached", () => {
    const result = analyseConfigFromForm(
      filled({ rules: [{ id: "has_abn", description: "States a valid ABN", severity: "high" }] }),
    );

    expect(result.config.rules).toEqual([{ id: "has_abn", description: "States a valid ABN", severity: "high" }]);
  });

  it("gives two rules with the same wording different ids", () => {
    const result = analyseConfigFromForm(
      filled({
        rules: [
          { id: "", description: "States an ABN", severity: "high" },
          { id: "", description: "States an ABN", severity: "low" },
        ],
      }),
    );

    expect(result.config.rules?.map((rule) => rule.id)).toEqual(["states_an_abn", "states_an_abn_2"]);
  });

  it("drops blank rows rather than saving them", () => {
    const result = analyseConfigFromForm(
      filled({
        rules: [
          { id: "", description: "States an ABN", severity: "high" },
          { id: "", description: "  ", severity: "medium" },
        ],
      }),
    );

    expect(result.config.rules).toHaveLength(1);
  });

  it("says what is missing when there are no rules", () => {
    const result = analyseConfigFromForm(filled({ rules: [{ id: "", description: "", severity: "medium" }] }));

    expect(result.problems).toEqual(["An analyse step needs at least one rule to judge documents against."]);
  });

  it("says what is missing when there are no fields", () => {
    const result = analyseConfigFromForm(filled({ fields: [] }));

    expect(result.problems).toEqual(["An analyse step needs at least one field to pull from each document."]);
  });

  it("refuses a threshold that is not a percentage", () => {
    const result = analyseConfigFromForm(filled({ reviewThresholdPercent: "150" }));

    expect(result.problems).toEqual(["The review threshold must be a percentage from 0 to 100."]);
  });

  it("leaves the threshold and instruction out when they are blank", () => {
    const result = analyseConfigFromForm(filled({ reviewThresholdPercent: "", instruction: "" }));

    expect(result.problems).toEqual([]);
    expect(result.config).not.toHaveProperty("reviewThreshold");
    expect(result.config).not.toHaveProperty("instruction");
  });

  it("leaves documentSteps out when every upload is analysed", () => {
    expect(analyseConfigFromForm(filled()).config).not.toHaveProperty("documentSteps");
  });
});

describe("analyseSubtitle", () => {
  it("prompts for rules on a new step", () => {
    expect(analyseSubtitle({})).toBe("No rules yet");
  });

  it("counts rules and fields", () => {
    const subtitle = analyseSubtitle({
      rules: [
        { id: "a", description: "A", severity: "low" },
        { id: "b", description: "B", severity: "low" },
      ],
      fields: [{ label: "X", annotation: "X (text)", instruction: "x", doneWhen: null }],
    });

    expect(subtitle).toBe("2 rules · 1 field");
  });

  it("uses the singular for one rule", () => {
    expect(analyseSubtitle({ rules: [{ id: "a", description: "A", severity: "low" }] })).toBe("1 rule · 0 fields");
  });
});
