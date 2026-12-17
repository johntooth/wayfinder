import { describe, expect, it } from "vitest";
import type { AnalyseRule } from "./analyse-node";
import type { ExtractionFieldResult, ExtractionRecord } from "./extraction-record";
import { detectFindings, MAX_FINDINGS_PER_RUN } from "./finding-detection";

const field = (
  key: string,
  value: string,
  extra: Partial<ExtractionFieldResult> = {},
): ExtractionFieldResult => ({
  key,
  value,
  confidence: 0.9,
  rationale: "",
  ...extra,
});

const verdict = (
  key: string,
  value: string,
  quote?: string,
  documentId = "doc",
): ExtractionFieldResult =>
  field(
    key,
    value,
    quote ? { sourceRef: { documentId, locator: "Clause", quote, check: "holds" } } : {},
  );

const record = (id: string, fields: ExtractionFieldResult[]): ExtractionRecord => ({
  id,
  label: id,
  fields,
  sourceDocumentIds: [`doc-${id}`],
});

const rules: AnalyseRule[] = [
  { id: "liability_cap", description: "Contains a liability cap", severity: "high" },
  { id: "has_insurance", description: "Requires insurance", severity: "medium" },
];

const ids = (names: string) => names.split("").map((name) => `r${name}`);

describe("detectFindings — pattern", () => {
  // Eight contracts; the first five omit a liability cap, each quoting different words.
  const planted = ["a", "b", "c", "d", "e", "f", "g", "h"].map((name, index) =>
    record(`r${name}`, [
      field("supplier", `Supplier ${name}`),
      verdict("liability_cap", index < 5 ? "fail" : "pass", `distinct wording number ${name} here`),
      verdict("has_insurance", "pass", `insurance clause for ${name} contract`),
    ]),
  );

  it("reports a rule failing across at least the threshold of documents, spanning exactly those records", () => {
    const findings = detectFindings(planted, rules, { threshold: 0.5 });

    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ kind: "pattern", recordIds: ids("abcde") });
    expect(findings[0]!.computedBasis).toMatchObject({
      measure: "rule_failures",
      ruleId: "liability_cap",
      failing: 5,
      applicable: 8,
      sharePercent: 63,
      thresholdPercent: 50,
    });
  });

  it("draws the finding's evidence from the failing verdicts' passages", () => {
    const [finding] = detectFindings(planted, rules, { threshold: 0.5 });

    expect(finding!.evidence.map((reference) => reference.quote)).toEqual(
      ["a", "b", "c", "d", "e"].map((name) => `distinct wording number ${name} here`),
    );
  });

  it("is silent when no rule fails often enough", () => {
    expect(detectFindings(planted, rules, { threshold: 0.7 })).toEqual([]);
  });

  it("does not count a rule that did not apply to a document", () => {
    const records = ["a", "b", "c", "d"].map((name, index) =>
      record(`r${name}`, [verdict("liability_cap", index < 2 ? "fail" : "na")]),
    );

    expect(
      detectFindings(records, rules, { threshold: 0.5, minimumDocuments: 2 })[0]!.computedBasis,
    ).toMatchObject({
      failing: 2,
      applicable: 2,
    });
  });

  it("looks at nothing when there are fewer documents than the minimum", () => {
    expect(
      detectFindings(planted.slice(0, 2), rules, { threshold: 0.5, minimumDocuments: 3 }),
    ).toEqual([]);
  });

  it("reports an extracted value shared by at least the threshold of documents", () => {
    const records = ["a", "b", "c", "d", "e"].map((name, index) =>
      record(`r${name}`, [
        field("governing_law", index < 4 ? "New South Wales" : "Victoria"),
        field("supplier", `Supplier ${name}`),
      ]),
    );

    const findings = detectFindings(records, [], { threshold: 0.6 });

    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ kind: "pattern", recordIds: ids("abcd") });
    expect(findings[0]!.computedBasis).toMatchObject({
      measure: "shared_value",
      fieldKey: "governing_law",
      value: "New South Wales",
      count: 4,
      applicable: 5,
    });
  });

  it("finds wording repeated across documents by near-duplicate clustering of the quoted passages", () => {
    const records = [
      record("ra", [
        verdict(
          "liability_cap",
          "pass",
          "The supplier shall indemnify the customer against all losses arising from breach.",
        ),
      ]),
      record("rb", [
        verdict(
          "liability_cap",
          "pass",
          "The supplier shall indemnify the customer against all losses arising from any breach.",
        ),
      ]),
      record("rc", [
        verdict(
          "liability_cap",
          "pass",
          "The supplier shall indemnify the customer against all losses arising from breach",
        ),
      ]),
      record("rd", [
        verdict("liability_cap", "pass", "Payment is due thirty days after the invoice date."),
      ]),
      record("re", [
        verdict("liability_cap", "pass", "This agreement is governed by the laws of Queensland."),
      ]),
    ];

    const findings = detectFindings(records, rules, { threshold: 0.5 });

    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ kind: "pattern", recordIds: ids("abc") });
    expect(findings[0]!.computedBasis).toMatchObject({
      measure: "recurring_wording",
      ruleId: "liability_cap",
      count: 3,
      applicable: 5,
    });
  });
});

describe("detectFindings — trend", () => {
  const periods = ["2024-01-01", "2024-02-01", "2024-03-01", "2024-04-01", "2024-05-01"];
  const prices = ["$100", "$110", "$125", "$140", "$1,160"];
  // Listed out of order on purpose: the trend is over the ordering field, not the listing.
  const shuffled = [2, 0, 4, 1, 3].map((index) =>
    record(`r${index}`, [
      field("period", periods[index]!),
      field("price", prices[index]!),
      field("noise", ["5", "1", "9", "2", "7"][index]!),
    ]),
  );

  it("reports a numeric field that rises across documents ordered by another field", () => {
    const findings = detectFindings(shuffled, [], {
      trends: [{ fieldKey: "price", orderByKey: "period" }],
    });

    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ kind: "trend", recordIds: ["r0", "r1", "r2", "r3", "r4"] });
    expect(findings[0]!.computedBasis).toMatchObject({
      measure: "monotone_trend",
      fieldKey: "price",
      orderByKey: "period",
      direction: "increasing",
      first: 100,
      last: 1160,
      documents: 5,
    });
  });

  it("reports a falling field as decreasing", () => {
    const falling = periods.map((period, index) =>
      record(`r${index}`, [field("period", period), field("price", String(100 - index * 10))]),
    );

    expect(
      detectFindings(falling, [], { trends: [{ fieldKey: "price", orderByKey: "period" }] })[0]!
        .computedBasis,
    ).toMatchObject({
      direction: "decreasing",
    });
  });

  it("reports nothing for a field that goes up and down", () => {
    expect(
      detectFindings(shuffled, [], { trends: [{ fieldKey: "noise", orderByKey: "period" }] }),
    ).toEqual([]);
  });

  it("reports no trend for a field that never changes", () => {
    const flat = periods.map((period, index) =>
      record(`r${index}`, [field("period", period), field("price", "100")]),
    );

    const findings = detectFindings(flat, [], {
      trends: [{ fieldKey: "price", orderByKey: "period" }],
    });

    expect(findings.filter((finding) => finding.kind === "trend")).toEqual([]);
  });

  it("leaves out a document missing either value, and says how many were used", () => {
    const withGap = [
      ...shuffled,
      record("r9", [field("period", "2024-06-01"), field("price", "")]),
    ];

    const [finding] = detectFindings(withGap, [], {
      trends: [{ fieldKey: "price", orderByKey: "period" }],
    });

    expect(finding!.recordIds).not.toContain("r9");
    expect(finding!.computedBasis).toMatchObject({ documents: 5 });
  });
});

describe("detectFindings — relationship", () => {
  // Ten documents; the three that omit a liability cap also omit insurance, and no others fail either rule.
  const planted = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"].map((name, index) =>
    record(`r${name}`, [
      verdict("liability_cap", index < 3 ? "fail" : "pass", `cap wording ${name} unique`),
      verdict("has_insurance", index < 3 ? "fail" : "pass", `insurance wording ${name} unique`),
    ]),
  );

  it("reports two rules that fail together, spanning exactly the documents failing both", () => {
    const findings = detectFindings(planted, rules, {
      threshold: 0.5,
      relationships: [{ firstRuleId: "liability_cap", secondRuleId: "has_insurance" }],
    });

    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ kind: "relationship", recordIds: ids("abc") });
    expect(findings[0]!.computedBasis).toMatchObject({
      measure: "co_failure",
      firstRuleId: "liability_cap",
      secondRuleId: "has_insurance",
      firstFailing: 3,
      bothFailing: 3,
      secondFailingWithoutFirst: 0,
    });
  });

  it("reports no relationship when the second rule fails just as often without the first", () => {
    const independent = planted.map((entry, index) =>
      record(entry.id, [
        entry.fields[0]!,
        verdict("has_insurance", index < 7 ? "fail" : "pass", `insurance ${entry.id}`),
      ]),
    );

    const findings = detectFindings(independent, rules, {
      threshold: 0.5,
      relationships: [{ firstRuleId: "liability_cap", secondRuleId: "has_insurance" }],
    });

    expect(findings.filter((finding) => finding.kind === "relationship")).toEqual([]);
  });
});

describe("detectFindings — outlier", () => {
  const fees = ["100", "102", "98", "101", "99", "103", "100", "480"];
  const planted = fees.map((fee, index) =>
    record(`r${index}`, [field("annual_fee", fee), field("supplier", `Supplier ${index}`)]),
  );

  it("reports the one document whose value falls far outside the rest", () => {
    const findings = detectFindings(planted, [], { outlierFieldKeys: ["annual_fee"] });

    expect(findings).toHaveLength(1);
    expect(findings[0]).toMatchObject({ kind: "outlier", recordIds: ["r7"] });
    expect(findings[0]!.computedBasis).toMatchObject({
      measure: "modified_z_score",
      fieldKey: "annual_fee",
      value: 480,
      median: 100.5,
      documents: 8,
    });
  });

  it("reports nothing when the values sit together", () => {
    expect(detectFindings(planted.slice(0, 7), [], { outlierFieldKeys: ["annual_fee"] })).toEqual(
      [],
    );
  });

  it("reports the odd one out where nearly every value is identical", () => {
    const records = ["100", "100", "100", "100", "100", "100", "100", "250"].map((fee, index) =>
      record(`r${index}`, [field("annual_fee", fee)]),
    );

    const outliers = detectFindings(records, [], { outlierFieldKeys: ["annual_fee"] }).filter(
      (finding) => finding.kind === "outlier",
    );

    expect(outliers).toHaveLength(1);
    expect(outliers[0]).toMatchObject({ recordIds: ["r7"] });
  });
});

describe("detectFindings — general", () => {
  const records = ["a", "b", "c", "d", "e", "f"].map((name, index) =>
    record(`r${name}`, [
      verdict("liability_cap", index < 4 ? "fail" : "pass", `wording ${name} different`),
      field("annual_fee", index === 5 ? "900" : String(100 + index)),
    ]),
  );
  const config = { threshold: 0.5, outlierFieldKeys: ["annual_fee"] };

  it("gives the same findings, in the same order, when run again", () => {
    expect(detectFindings(records, rules, config)).toEqual(detectFindings(records, rules, config));
    expect(
      detectFindings([...records].reverse(), rules, config).map((finding) => finding.kind),
    ).toEqual(detectFindings(records, rules, config).map((finding) => finding.kind));
  });

  it("never cites a document that has no records", () => {
    for (const finding of detectFindings(records, rules, config))
      expect(finding.recordIds.length).toBeGreaterThan(0);
  });

  it("stops at the most findings a run may hold", () => {
    const many = Array.from({ length: 30 }, (_, index) =>
      record(`r${index}`, [
        field("value", String(index % 2 === 0 ? 100 : 100)),
        ...Array.from({ length: 40 }, (_, ruleIndex) => verdict(`rule_${ruleIndex}`, "fail")),
      ]),
    );
    const manyRules = Array.from(
      { length: 40 },
      (_, index): AnalyseRule => ({
        id: `rule_${index}`,
        description: `Rule ${index}`,
        severity: "low",
      }),
    );

    expect(detectFindings(many, manyRules, { threshold: 0.5 }).length).toBe(MAX_FINDINGS_PER_RUN);
  });
});
