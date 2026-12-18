import { describe, expect, it } from "vitest";
import {
  analyseContributionsOf,
  analyseExtractionSchema,
  contributionKindsOf,
  analyseOutputFields,
  analyseRulesOf,
  DEFAULT_REVIEW_THRESHOLD,
  needsReview,
  parseVerdict,
  reviewThresholdOf,
  verdictFieldFor,
  type AnalyseNodeConfig,
} from "./analyse-node";
import type { ExtractionFieldResult } from "./extraction-record";
import { findingsOf } from "./analyse-node";

const config = (overrides: Partial<AnalyseNodeConfig> = {}): AnalyseNodeConfig => ({
  fields: [
    {
      label: "Supplier",
      annotation: "Supplier (text)",
      instruction: "The supplier's legal name.",
      doneWhen: null,
    },
  ],
  rules: [
    {
      id: "has_insurance",
      description: "The supplier holds public liability insurance.",
      severity: "high",
    },
  ],
  ...overrides,
});

describe("analyse node config accessors", () => {
  it("reads no rules from a config that has none", () => {
    expect(analyseRulesOf({})).toEqual([]);
  });

  it("falls back to the default review threshold when none is set or the value is out of range", () => {
    expect(reviewThresholdOf({})).toBe(DEFAULT_REVIEW_THRESHOLD);
    expect(reviewThresholdOf({ reviewThreshold: 0.9 })).toBe(0.9);
    expect(reviewThresholdOf({ reviewThreshold: 4 })).toBe(DEFAULT_REVIEW_THRESHOLD);
    expect(reviewThresholdOf({ reviewThreshold: -1 })).toBe(DEFAULT_REVIEW_THRESHOLD);
  });
});

describe("parseVerdict", () => {
  it("accepts the four verdicts however they are cased or spaced", () => {
    expect(parseVerdict("pass")).toBe("pass");
    expect(parseVerdict(" FAIL ")).toBe("fail");
    expect(parseVerdict("Partial")).toBe("partial");
    expect(parseVerdict("na")).toBe("na");
    expect(parseVerdict("N/A")).toBe("na");
  });

  it("refuses anything else", () => {
    expect(parseVerdict("maybe")).toBeNull();
    expect(parseVerdict("")).toBeNull();
  });
});

describe("verdictFieldFor", () => {
  it("describes a rule as a verdict field keyed by the rule id", () => {
    const field = verdictFieldFor({
      id: "has_insurance",
      description: "Holds insurance.",
      severity: "high",
    });
    expect(field).toMatchObject({
      key: "has_insurance",
      label: "Holds insurance.",
      type: "verdict",
      options: ["pass", "fail", "partial", "na"],
    });
  });
});

describe("analyseExtractionSchema", () => {
  it("builds the extraction schema from the fields alone, so a rules-only change leaves it unchanged", () => {
    const first = analyseExtractionSchema(config());
    const second = analyseExtractionSchema(
      config({ rules: [{ id: "other_rule", description: "Something else.", severity: "low" }] }),
    );

    expect(first.error).toBeUndefined();
    expect(first.data!.fields.map((field) => field.field.key)).toEqual(["supplier"]);
    expect(first.data).toEqual(second.data);
    expect(first.data!.input.cardinality).toBe("one_per_file");
  });

  it("carries the node's instruction as the extraction guidance", () => {
    const schema = analyseExtractionSchema(config({ instruction: "Read the tender response." }));
    expect(schema.data!.input.guidance).toBe("Read the tender response.");
  });

  it("refuses a node with no rules", () => {
    const result = analyseExtractionSchema(config({ rules: [] }));
    expect(result.error?.code).toBe("VALIDATION_FAILED");
    expect(result.error?.message).toContain("rule");
  });

  it("refuses a node with no fields", () => {
    const result = analyseExtractionSchema(config({ fields: [] }));
    expect(result.error?.code).toBe("VALIDATION_FAILED");
    expect(result.error?.message).toContain("field");
  });

  it("refuses duplicate rule ids and ids that collide with an extracted field", () => {
    const duplicate = analyseExtractionSchema(
      config({
        rules: [
          { id: "a_rule", description: "One.", severity: "low" },
          { id: "a_rule", description: "Two.", severity: "low" },
        ],
      }),
    );
    expect(duplicate.error?.message).toContain("a_rule");

    const collides = analyseExtractionSchema(
      config({ rules: [{ id: "supplier", description: "Clash.", severity: "low" }] }),
    );
    expect(collides.error?.message).toContain("supplier");
  });

  it("refuses a rule id that is not a lowercase key and a rule with no description", () => {
    expect(
      analyseExtractionSchema(
        config({ rules: [{ id: "Has Insurance", description: "x", severity: "low" }] }),
      ).error?.code,
    ).toBe("VALIDATION_FAILED");
    expect(
      analyseExtractionSchema(
        config({ rules: [{ id: "ok_rule", description: "  ", severity: "low" }] }),
      ).error?.code,
    ).toBe("VALIDATION_FAILED");
  });

  it("refuses an extracted field the extraction parser refuses", () => {
    const result = analyseExtractionSchema(
      config({
        fields: [
          { label: "Supplier", annotation: "Supplier (text)", instruction: "  ", doneWhen: null },
        ],
      }),
    );
    expect(result.error?.code).toBe("VALIDATION_FAILED");
  });
});

const result = (overrides: Partial<ExtractionFieldResult> = {}): ExtractionFieldResult => ({
  key: "has_insurance",
  value: "pass",
  confidence: 0.9,
  rationale: "Certificate attached.",
  sourceRef: { documentId: "d1", locator: "p2", quote: "Insured to £5m", check: "holds" },
  ...overrides,
});

describe("needsReview", () => {
  it("leaves a confident verdict whose quote held for no review", () => {
    expect(needsReview(result(), 0.7)).toBe(false);
  });

  it("flags a failed or unchecked citation", () => {
    expect(
      needsReview(result({ sourceRef: { documentId: "d1", locator: "p2", check: "fails" } }), 0.7),
    ).toBe(true);
    expect(
      needsReview(
        result({ sourceRef: { documentId: "d1", locator: "p2", check: "unchecked" } }),
        0.7,
      ),
    ).toBe(true);
  });

  it("flags a verdict with no evidence at all", () => {
    expect(needsReview(result({ sourceRef: undefined }), 0.7)).toBe(true);
  });

  it("flags confidence under the threshold, and treats the threshold itself as fine", () => {
    expect(needsReview(result({ confidence: 0.69 }), 0.7)).toBe(true);
    expect(needsReview(result({ confidence: 0.7 }), 0.7)).toBe(false);
  });

  it("flags a partial verdict as ambiguous", () => {
    expect(needsReview(result({ value: "partial" }), 0.7)).toBe(true);
  });

  it("does not list a verdict a person has set, whatever evidence it lost in the correction", () => {
    expect(
      needsReview(
        result({ provenance: "human_corrected", confidence: 1, sourceRef: undefined }),
        0.7,
      ),
    ).toBe(false);
  });

  it("does not demand evidence for a not-applicable verdict", () => {
    expect(needsReview(result({ value: "na", sourceRef: undefined }), 0.7)).toBe(false);
  });
});

describe("analyseOutputFields", () => {
  it("names the counts and one summary per rule, which later steps and approvals read", () => {
    const fields = analyseOutputFields(config());
    expect(fields.map((field) => field.key)).toEqual([
      "documents_analysed",
      "needs_review",
      "has_insurance",
    ]);
    expect(fields[2]).toMatchObject({
      label: "The supplier holds public liability insurance.",
      type: "text",
    });
  });

  it("refuses a rule id that would shadow a count", () => {
    const result = analyseExtractionSchema(
      config({ rules: [{ id: "needs_review", description: "Clash.", severity: "low" }] }),
    );
    expect(result.error?.message).toContain("needs_review");
  });
});

describe("findingsOf", () => {
  it("is null for a step that looks for no findings", () => {
    expect(findingsOf(config())).toBeNull();
  });

  it("is the findings config, however little of it is set", () => {
    expect(findingsOf(config({ findings: {} }))).toEqual({});
  });
});

describe("analyseExtractionSchema — findings", () => {
  const withFindings = (findings: AnalyseNodeConfig["findings"]) =>
    analyseExtractionSchema(config({ findings }));

  it("accepts findings that name fields and rules the step has", () => {
    const two = config({
      fields: [
        {
          label: "Fee",
          annotation: "Fee (number)",
          instruction: "The annual fee.",
          doneWhen: null,
        },
        {
          label: "Period",
          annotation: "Period (date)",
          instruction: "The period.",
          doneWhen: null,
        },
      ],
      rules: [
        { id: "has_cap", description: "Has a cap", severity: "low" },
        { id: "has_insurance", description: "Has insurance", severity: "low" },
      ],
      findings: {
        threshold: 0.6,
        minimumDocuments: 4,
        trends: [{ fieldKey: "fee", orderByKey: "period" }],
        relationships: [{ firstRuleId: "has_cap", secondRuleId: "has_insurance" }],
        outlierFieldKeys: ["fee"],
      },
    });

    expect(analyseExtractionSchema(two).error).toBeUndefined();
  });

  it("accepts an empty findings config", () => {
    expect(withFindings({}).error).toBeUndefined();
  });

  it("refuses a threshold outside 0 to 1", () => {
    expect(withFindings({ threshold: 0 }).error?.message).toMatch(/threshold/i);
    expect(withFindings({ threshold: 1.5 }).error?.message).toMatch(/threshold/i);
  });

  it("refuses fewer than two documents as the minimum", () => {
    expect(withFindings({ minimumDocuments: 1 }).error?.message).toMatch(/at least two/i);
    expect(withFindings({ minimumDocuments: 2.5 }).error?.message).toMatch(/at least two/i);
  });

  it("refuses a trend over a field the step does not extract", () => {
    expect(
      withFindings({ trends: [{ fieldKey: "price", orderByKey: "supplier" }] }).error?.message,
    ).toMatch(/"price"/);
    expect(
      withFindings({ trends: [{ fieldKey: "supplier", orderByKey: "period" }] }).error?.message,
    ).toMatch(/"period"/);
  });

  it("refuses a trend that orders a field by itself", () => {
    expect(
      withFindings({ trends: [{ fieldKey: "supplier", orderByKey: "supplier" }] }).error?.message,
    ).toMatch(/itself/i);
  });

  it("refuses a relationship between rules the step does not have", () => {
    expect(
      withFindings({ relationships: [{ firstRuleId: "has_insurance", secondRuleId: "missing" }] })
        .error?.message,
    ).toMatch(/"missing"/);
  });

  it("refuses a relationship between a rule and itself", () => {
    expect(
      withFindings({
        relationships: [{ firstRuleId: "has_insurance", secondRuleId: "has_insurance" }],
      }).error?.message,
    ).toMatch(/itself/i);
  });

  it("refuses an outlier check on a field the step does not extract", () => {
    expect(withFindings({ outlierFieldKeys: ["fee"] }).error?.message).toMatch(/"fee"/);
  });

  it("leaves the extraction schema unchanged by findings, so a findings-only edit keeps the extract receipt", () => {
    expect(withFindings({ threshold: 0.9 }).data).toEqual(analyseExtractionSchema(config()).data);
  });
});

describe("contribution documents", () => {
  it("reads no contributions from a step that names none", () => {
    expect(analyseContributionsOf(config())).toEqual([]);
  });

  it("reads uploads and generated documents unless the step narrows it", () => {
    expect(contributionKindsOf({ slot: "legal" })).toEqual(["upload", "generated"]);
    expect(contributionKindsOf({ slot: "legal", kinds: ["upload"] })).toEqual(["upload"]);
    expect(contributionKindsOf({ slot: "legal", kinds: [] })).toEqual(["upload", "generated"]);
  });

  it("refuses a slot named twice", () => {
    const result = analyseExtractionSchema(config({ contributions: [{ slot: "legal" }, { slot: "legal" }] }));

    expect(result.error?.message).toContain('The "legal" slot is named more than once');
  });

  it("refuses a contribution with no slot", () => {
    const result = analyseExtractionSchema(config({ contributions: [{ slot: " " }] }));

    expect(result.error?.message).toContain("needs a slot");
  });

  it("accepts distinct slots", () => {
    const result = analyseExtractionSchema(config({ contributions: [{ slot: "legal" }, { slot: "finance", kinds: ["upload"] }] }));

    expect(result.error).toBeUndefined();
  });
});
