import { describe, expect, it } from "vitest";
import {
  describeFinding,
  refuseUncitedFinding,
  statementIntroducesNumbers,
  type FindingCandidate,
} from "./finding";

const candidate = (overrides: Partial<FindingCandidate> = {}): FindingCandidate => ({
  kind: "pattern",
  recordIds: ["r1", "r2"],
  evidence: [],
  computedBasis: {
    measure: "rule_failures",
    ruleId: "liability_cap",
    ruleDescription: "Contains a liability cap",
    failing: 14,
    applicable: 22,
    sharePercent: 64,
    thresholdPercent: 50,
  },
  ...overrides,
});

describe("refuseUncitedFinding", () => {
  it("accepts a finding that spans records", () => {
    expect(refuseUncitedFinding(candidate()).error).toBeUndefined();
  });

  it("refuses a finding that spans no records", () => {
    expect(refuseUncitedFinding(candidate({ recordIds: [] })).error?.code).toBe(
      "VALIDATION_FAILED",
    );
  });
});

describe("statementIntroducesNumbers", () => {
  const basis = candidate().computedBasis;

  it("accepts a statement that uses only the numbers it was given", () => {
    expect(
      statementIntroducesNumbers("14 of 22 documents (64%) fail the liability cap rule.", basis),
    ).toBe(false);
  });

  it("rejects a statement with a number the basis does not contain", () => {
    expect(
      statementIntroducesNumbers("15 of 22 documents fail the liability cap rule.", basis),
    ).toBe(true);
  });

  it("allows numbers that are part of a name in the basis", () => {
    expect(
      statementIntroducesNumbers("Rule 7a fails in 14 documents.", {
        ...basis,
        ruleDescription: "Rule 7a",
      }),
    ).toBe(false);
  });

  it("allows a statement with no numbers at all", () => {
    expect(statementIntroducesNumbers("Most documents omit the cap.", basis)).toBe(false);
  });

  it("reads thousands separators and decimals as one number", () => {
    expect(
      statementIntroducesNumbers("Rose from 1,200 to 3.5.", { ...basis, first: 1200, last: 3.5 }),
    ).toBe(false);
  });
});

describe("describeFinding", () => {
  it("states a rule failure pattern from its numbers", () => {
    expect(describeFinding(candidate())).toBe(
      "14 of 22 applicable documents (64%) fail the rule “Contains a liability cap”.",
    );
  });

  it("states a shared value", () => {
    const text = describeFinding(
      candidate({
        computedBasis: {
          measure: "shared_value",
          fieldKey: "governing_law",
          value: "NSW",
          count: 4,
          applicable: 5,
          sharePercent: 80,
          thresholdPercent: 50,
        },
      }),
    );

    expect(text).toBe("4 of 5 documents (80%) give “NSW” for governing_law.");
  });

  it("states recurring wording", () => {
    const text = describeFinding(
      candidate({
        computedBasis: {
          measure: "recurring_wording",
          ruleId: "r",
          ruleDescription: "Indemnity",
          count: 3,
          applicable: 5,
          sharePercent: 60,
          thresholdPercent: 50,
        },
      }),
    );

    expect(text).toBe(
      "3 of 5 documents (60%) use near-identical wording for the rule “Indemnity”.",
    );
  });

  it("states a trend", () => {
    const text = describeFinding(
      candidate({
        kind: "trend",
        computedBasis: {
          measure: "monotone_trend",
          fieldKey: "price",
          orderByKey: "period",
          direction: "increasing",
          first: 100,
          last: 1160,
          documents: 5,
        },
      }),
    );

    expect(text).toBe("price rises from 100 to 1160 across 5 documents ordered by period.");
  });

  it("states a co-failure", () => {
    const text = describeFinding(
      candidate({
        kind: "relationship",
        computedBasis: {
          measure: "co_failure",
          firstRuleId: "a",
          firstRuleDescription: "Has a cap",
          secondRuleId: "b",
          secondRuleDescription: "Has insurance",
          firstFailing: 3,
          bothFailing: 3,
          secondFailingWithoutFirst: 0,
          documents: 10,
        },
      }),
    );

    expect(text).toBe(
      "Of 3 documents failing “Has a cap”, 3 also fail “Has insurance”; it fails in 0 others.",
    );
  });

  it("states an outlier", () => {
    const text = describeFinding(
      candidate({
        kind: "outlier",
        computedBasis: {
          measure: "modified_z_score",
          fieldKey: "annual_fee",
          value: 480,
          median: 100.5,
          deviationScore: 87.4,
          documents: 8,
        },
      }),
    );

    expect(text).toBe(
      "annual_fee is 480 in one document, far from the median of 100.5 across 8 documents.",
    );
  });

  it("introduces no number its own basis lacks", () => {
    const finding = candidate();

    expect(statementIntroducesNumbers(describeFinding(finding), finding.computedBasis)).toBe(false);
  });
});
