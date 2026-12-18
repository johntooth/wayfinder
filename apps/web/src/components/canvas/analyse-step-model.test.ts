import { describe, expect, it } from "vitest";
import {
  analyseConfigFromForm,
  analyseFormFromConfig,
  analyseSubtitle,
  contributionChoices,
  emptyAnalyseForm,
  findingChoices,
  toggleContribution,
  type AnalyseForm,
} from "./analyse-step-model";

const filled = (overrides: Partial<AnalyseForm> = {}): AnalyseForm => ({
  ...emptyAnalyseForm(),
  fields: [
    {
      label: "Supplier name",
      type: "text",
      optional: false,
      options: [],
      instruction: "The supplier's legal name.",
      locked: false,
    },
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
      fields: [
        {
          label: "Supplier name",
          annotation: "Supplier name (text)",
          instruction: "The legal name.",
          doneWhen: null,
        },
      ],
      rules: [{ id: "has_abn", description: "States an ABN", severity: "low" }],
      instruction: "Read the schedule first.",
      reviewThreshold: 0.85,
    });

    expect(form.documentStepIds).toEqual(["node-1"]);
    expect(form.fields[0]).toMatchObject({
      label: "Supplier name",
      instruction: "The legal name.",
    });
    expect(form.rules).toEqual([{ id: "has_abn", description: "States an ABN", severity: "low" }]);
    expect(form.instruction).toBe("Read the schedule first.");
    expect(form.reviewThresholdPercent).toBe("85");
  });
});

describe("analyseConfigFromForm", () => {
  it("builds every config setting the panel offers", () => {
    const result = analyseConfigFromForm(
      filled({
        documentStepIds: ["node-1"],
        instruction: " Read the schedule first. ",
        reviewThresholdPercent: "85",
      }),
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

    expect(result.config.rules).toEqual([
      { id: "has_abn", description: "States a valid ABN", severity: "high" },
    ]);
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

    expect(result.config.rules?.map((rule) => rule.id)).toEqual([
      "states_an_abn",
      "states_an_abn_2",
    ]);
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
    const result = analyseConfigFromForm(
      filled({ rules: [{ id: "", description: "", severity: "medium" }] }),
    );

    expect(result.problems).toEqual([
      "An analyse step needs at least one rule to judge documents against.",
    ]);
  });

  it("says what is missing when there are no fields", () => {
    const result = analyseConfigFromForm(filled({ fields: [] }));

    expect(result.problems).toEqual([
      "An analyse step needs at least one field to pull from each document.",
    ]);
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

const numberField = (label: string) => ({
  label,
  type: "number" as const,
  optional: false,
  options: [],
  instruction: `The ${label}.`,
  locked: false,
});

const findingsForm = (
  overrides: Partial<AnalyseForm["findings"]> = {},
): AnalyseForm["findings"] => ({
  ...emptyAnalyseForm().findings,
  enabled: true,
  ...overrides,
});

describe("findings settings", () => {
  it("starts with findings off and the engine's own defaults showing", () => {
    expect(emptyAnalyseForm().findings).toEqual({
      enabled: false,
      thresholdPercent: "50",
      minimumDocuments: "3",
      trends: [],
      relationships: [],
      outlierFieldKeys: [],
    });
  });

  it("reads a saved findings config back into the form", () => {
    const form = analyseFormFromConfig({
      findings: {
        threshold: 0.6,
        minimumDocuments: 4,
        trends: [{ fieldKey: "price", orderByKey: "invoice_date" }],
        relationships: [{ firstRuleId: "has_abn", secondRuleId: "has_insurance" }],
        outlierFieldKeys: ["price"],
      },
    });

    expect(form.findings).toEqual({
      enabled: true,
      thresholdPercent: "60",
      minimumDocuments: "4",
      trends: [{ fieldKey: "price", orderByKey: "invoice_date" }],
      relationships: [{ firstRuleId: "has_abn", secondRuleId: "has_insurance" }],
      outlierFieldKeys: ["price"],
    });
  });

  it("opens a step that asks for findings with no settings on the defaults", () => {
    expect(analyseFormFromConfig({ findings: {} }).findings).toMatchObject({
      enabled: true,
      thresholdPercent: "50",
      minimumDocuments: "3",
    });
  });

  it("saves no findings config while findings are off, however the other settings read", () => {
    const result = analyseConfigFromForm(
      filled({ findings: { ...findingsForm(), enabled: false, minimumDocuments: "1" } }),
    );

    expect(result.problems).toEqual([]);
    expect(result.config).not.toHaveProperty("findings");
  });

  it("saves the settings it was given, leaving out empty lists", () => {
    const result = analyseConfigFromForm(
      filled({
        findings: findingsForm({ thresholdPercent: "60", minimumDocuments: "4" }),
      }),
    );

    expect(result.problems).toEqual([]);
    expect(result.config.findings).toEqual({ threshold: 0.6, minimumDocuments: 4 });
  });

  it("saves trends, relationships and outlier fields that name real fields and rules", () => {
    const result = analyseConfigFromForm(
      filled({
        fields: [numberField("Price"), numberField("Invoice date")],
        rules: [
          { id: "", description: "States an ABN", severity: "high" },
          { id: "", description: "Holds insurance", severity: "low" },
        ],
        findings: findingsForm({
          trends: [{ fieldKey: "price", orderByKey: "invoice_date" }],
          relationships: [{ firstRuleId: "states_an_abn", secondRuleId: "holds_insurance" }],
          outlierFieldKeys: ["price"],
        }),
      }),
    );

    expect(result.problems).toEqual([]);
    expect(result.config.findings).toMatchObject({
      trends: [{ fieldKey: "price", orderByKey: "invoice_date" }],
      relationships: [{ firstRuleId: "states_an_abn", secondRuleId: "holds_insurance" }],
      outlierFieldKeys: ["price"],
    });
  });

  it("drops trend and relationship rows that are not filled in", () => {
    const result = analyseConfigFromForm(
      filled({
        findings: findingsForm({
          trends: [{ fieldKey: "", orderByKey: "" }],
          relationships: [{ firstRuleId: "states_an_abn", secondRuleId: "" }],
        }),
      }),
    );

    expect(result.problems).toEqual([]);
    expect(result.config.findings).toEqual({ threshold: 0.5, minimumDocuments: 3 });
  });

  it("refuses a threshold that is not above 0 and at most 100", () => {
    for (const thresholdPercent of ["0", "101", "abc"]) {
      const result = analyseConfigFromForm(
        filled({ findings: findingsForm({ thresholdPercent }) }),
      );
      expect(result.problems).toEqual([
        "The findings threshold must be a percentage above 0 and up to 100.",
      ]);
    }
  });

  it("refuses fewer than two documents", () => {
    for (const minimumDocuments of ["1", "2.5", ""]) {
      const result = analyseConfigFromForm(
        filled({ findings: findingsForm({ minimumDocuments }) }),
      );
      expect(result.problems).toEqual([
        "Findings need a whole number of at least 2 documents to be drawn from.",
      ]);
    }
  });

  it("lets the domain refuse a trend or relationship that cannot run", () => {
    const result = analyseConfigFromForm(
      filled({
        findings: findingsForm({
          trends: [{ fieldKey: "supplier_name", orderByKey: "supplier_name" }],
        }),
      }),
    );

    expect(result.problems).toEqual(["A trend cannot order a field by itself."]);
  });
});

describe("findingChoices", () => {
  it("offers the extracted fields and the rules as they will be saved, skipping blank rows", () => {
    const choices = findingChoices(
      filled({
        fields: [numberField("Price"), numberField("  ")],
        rules: [
          { id: "", description: "States an ABN", severity: "high" },
          { id: "has_insurance", description: "Holds insurance", severity: "low" },
          { id: "", description: "", severity: "medium" },
        ],
      }),
    );

    expect(choices.fields).toEqual([{ key: "price", label: "Price" }]);
    expect(choices.rules).toEqual([
      { id: "states_an_abn", description: "States an ABN" },
      { id: "has_insurance", description: "Holds insurance" },
    ]);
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
    expect(analyseSubtitle({ rules: [{ id: "a", description: "A", severity: "low" }] })).toBe(
      "1 rule · 0 fields",
    );
  });
});

describe("a case's contributions", () => {
  it("reads the slots a saved step analyses, with the kinds it narrowed to", () => {
    const form = analyseFormFromConfig({
      contributions: [{ slot: "legal" }, { slot: "finance", kinds: ["upload"] }],
    });

    expect(form.contributions).toEqual([
      { slot: "legal", uploads: true, generated: true },
      { slot: "finance", uploads: true, generated: false },
    ]);
  });

  it("saves the ticked slots, leaving the kinds out when both are read", () => {
    const result = analyseConfigFromForm(
      filled({
        contributions: [
          { slot: "legal", uploads: true, generated: true },
          { slot: "finance", uploads: false, generated: true },
        ],
      }),
    );

    expect(result.config.contributions).toEqual([{ slot: "legal" }, { slot: "finance", kinds: ["generated"] }]);
  });

  it("saves no contributions when none are ticked", () => {
    expect(analyseConfigFromForm(filled()).config).not.toHaveProperty("contributions");
  });

  it("names a slot with neither kind ticked as a problem", () => {
    const result = analyseConfigFromForm(filled({ contributions: [{ slot: "legal", uploads: false, generated: false }] }));

    expect(result.problems).toContain("Tick uploads, generated documents or both for each contribution.");
  });

  it("offers the flow's slots, keeping one the flow no longer declares so it can be removed", () => {
    expect(
      contributionChoices([{ key: "legal", label: "Legal review" }], [{ slot: "gone", uploads: true, generated: true }]),
    ).toEqual([
      { slot: "legal", label: "Legal review" },
      { slot: "gone", label: "gone (no longer declared)" },
    ]);
  });

  it("ticks and unticks a slot", () => {
    const ticked = toggleContribution([], "legal");

    expect(ticked).toEqual([{ slot: "legal", uploads: true, generated: true }]);
    expect(toggleContribution(ticked, "legal")).toEqual([]);
  });
});
