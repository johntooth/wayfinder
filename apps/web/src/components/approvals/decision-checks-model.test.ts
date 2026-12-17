import { describe, expect, it } from "vitest";
import type { DecisionChecks } from "@wayfinder/application";
import { assignmentNotice, decisionChecksNotice } from "./decision-checks-model";

const checks = (overrides: Partial<DecisionChecks> = {}): DecisionChecks => ({
  separation: { rules: [], violations: [], skippedForTestRun: false },
  evidence: null,
  ...overrides,
});

const failing = {
  recordId: "r1",
  fieldKey: "has_abn",
  documentId: "d1",
  from: "holds" as const,
  to: "fails" as const,
};

describe("decisionChecksNotice", () => {
  it("says nothing when the step sets no rules and the subject is not an analysis", () => {
    expect(decisionChecksNotice(checks())).toEqual({ blocked: [], warnings: [], notes: [] });
  });

  it("blocks the decision with the rule that bars the approver", () => {
    const notice = decisionChecksNotice(
      checks({
        separation: {
          rules: ["notRequester"],
          violations: [
            {
              rule: "notRequester",
              message: "The approver cannot be the person who raised this approval.",
            },
          ],
          skippedForTestRun: false,
        },
      }),
    );

    expect(notice.blocked).toEqual(["The approver cannot be the person who raised this approval."]);
  });

  it("notes that a test run skips the rules", () => {
    const notice = decisionChecksNotice(
      checks({ separation: { rules: ["notRequester"], violations: [], skippedForTestRun: true } }),
    );

    expect(notice.notes).toEqual(["Separation-of-duties rules are skipped in a test run."]);
    expect(notice.blocked).toEqual([]);
  });

  it("warns, without blocking, about quotes that no longer match their documents", () => {
    const notice = decisionChecksNotice(
      checks({
        evidence: {
          runId: "run-1",
          checked: 6,
          nowFailing: [failing, { ...failing, recordId: "r2" }],
          unreadableDocumentIds: [],
        },
      }),
    );

    expect(notice.warnings).toEqual([
      "2 of 6 quoted passages no longer match their documents. Review them before approving.",
    ]);
    expect(notice.blocked).toEqual([]);
  });

  it("warns about documents that could not be read again", () => {
    const notice = decisionChecksNotice(
      checks({
        evidence: {
          runId: "run-1",
          checked: 3,
          nowFailing: [],
          unreadableDocumentIds: ["d1", "d2"],
        },
      }),
    );

    expect(notice.warnings).toEqual([
      "2 documents could not be read again, so their quotes were not re-checked.",
    ]);
  });

  it("notes that the evidence was re-checked and holds", () => {
    const notice = decisionChecksNotice(
      checks({
        evidence: { runId: "run-1", checked: 4, nowFailing: [], unreadableDocumentIds: [] },
      }),
    );

    expect(notice.notes).toEqual([
      "Evidence re-checked just now: all 4 quoted passages still match their documents.",
    ]);
  });
});

describe("assignmentNotice", () => {
  it("says nothing when the step sets no rules", () => {
    expect(assignmentNotice(null)).toEqual([]);
  });

  it("explains a suggested approver who was left out, and why", () => {
    const lines = assignmentNotice({
      rules: ["notRequester"],
      suggestionSkipped: [
        {
          rule: "notRequester",
          message: "The approver cannot be the person who raised this approval.",
        },
      ],
      skippedForTestRun: false,
    });

    expect(lines).toEqual([
      "The suggested approver was left out. The approver cannot be the person who raised this approval. Choose someone else.",
    ]);
  });

  it("says a test run skips the rules", () => {
    expect(
      assignmentNotice({ rules: ["notRequester"], suggestionSkipped: [], skippedForTestRun: true }),
    ).toEqual(["This is a test run, so the step's separation-of-duties rules are not applied."]);
  });

  it("says nothing when the rules allowed the suggestion", () => {
    expect(
      assignmentNotice({
        rules: ["notRequester"],
        suggestionSkipped: [],
        skippedForTestRun: false,
      }),
    ).toEqual([]);
  });
});
