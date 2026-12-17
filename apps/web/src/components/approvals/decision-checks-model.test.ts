import { describe, expect, it } from "vitest";
import type { DecisionChecks } from "@wayfinder/application";
import { assignmentNotice, decisionChecksNotice } from "./decision-checks-model";

const checks = (overrides: Partial<DecisionChecks> = {}): DecisionChecks => ({
  separation: { rules: [], violations: [], skippedForTestRun: false },
  signIn: { windowMinutes: null, recent: true, skippedForTestRun: false },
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
    expect(decisionChecksNotice(checks())).toEqual({ blocked: [], warnings: [], notes: [], reauthMinutes: null });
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

describe("decisionChecksNotice — recent sign-in", () => {
  it("asks the approver to sign in again when their sign-in is older than the step's window", () => {
    const notice = decisionChecksNotice(
      checks({ signIn: { windowMinutes: 15, recent: false, skippedForTestRun: false } }),
    );

    expect(notice.reauthMinutes).toBe(15);
    expect(notice.warnings).toEqual(["This approval needs you to have signed in within the last 15 minutes."]);
  });

  it("asks for nothing when their sign-in is recent enough", () => {
    const notice = decisionChecksNotice(checks({ signIn: { windowMinutes: 15, recent: true, skippedForTestRun: false } }));

    expect(notice.reauthMinutes).toBeNull();
    expect(notice.warnings).toEqual([]);
  });

  it("notes that a test run skips the window", () => {
    const notice = decisionChecksNotice(checks({ signIn: { windowMinutes: 15, recent: true, skippedForTestRun: true } }));

    expect(notice.reauthMinutes).toBeNull();
    expect(notice.notes).toEqual(["The recent sign-in requirement is skipped in a test run."]);
  });

  it("does not ask when the decision is signed with a certificate, which proves identity afresh", () => {
    const notice = decisionChecksNotice(
      checks({ signIn: { windowMinutes: 15, recent: false, skippedForTestRun: false } }),
      { signedWithCertificate: true },
    );

    expect(notice.reauthMinutes).toBeNull();
    expect(notice.warnings).toEqual([]);
    expect(notice.notes).toEqual(["Signing with your certificate counts as signing in again."]);
  });

  it("says 1 minute, not 1 minutes", () => {
    const notice = decisionChecksNotice(checks({ signIn: { windowMinutes: 1, recent: false, skippedForTestRun: false } }));

    expect(notice.warnings).toEqual(["This approval needs you to have signed in within the last minute."]);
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
