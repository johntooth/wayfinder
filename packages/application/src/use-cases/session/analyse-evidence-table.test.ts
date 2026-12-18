import { describe, expect, it } from "vitest";
import { evidenceTableSheets } from "./analyse-evidence-table";
import type { AnalyseResult, AnalyseVerdictView } from "./analyse-result";

const verdict = (overrides: Partial<AnalyseVerdictView> = {}): AnalyseVerdictView => ({
  ruleId: "has_insurance",
  description: "Holds insurance.",
  severity: "high",
  verdict: "pass",
  confidence: 0.92,
  rationale: "The schedule lists a policy.",
  sourceRef: {
    documentId: "doc-1",
    locator: "Section 3",
    quote: "Public liability cover of $20m",
    anchorLevel: "span",
    start: 10,
    end: 40,
    check: "holds",
  },
  humanCorrected: false,
  needsReview: false,
  ...overrides,
});

const resultWith = (
  verdicts: AnalyseVerdictView[],
  excluded: AnalyseResult["excluded"] = [],
  findings: AnalyseResult["findings"] = [],
): AnalyseResult => ({
  run: {
    id: "run-1",
    status: "complete",
    flowVersionId: "v1",
    stages: [],
    modelStamp: null,
    doneCount: 1,
    failedCount: 0,
    unreadableCount: 0,
  },
  rules: [{ id: "has_insurance", description: "Holds insurance.", severity: "high" }],
  reviewThreshold: 0.7,
  documents: [
    { recordId: "rec-1", documentId: "doc-1", filename: "contract.pdf", contribution: null, extracted: [], verdicts },
  ],
  excluded,
  contributions: [],
  findings,
});

describe("evidenceTableSheets", () => {
  it("lists each finding with the documents it spans and the numbers it was computed from", () => {
    const sheets = evidenceTableSheets(
      resultWith(
        [verdict()],
        [],
        [
          {
            id: "f1",
            runId: "run-1",
            kind: "pattern",
            statement: "1 of 1 documents fail Holds insurance.",
            recordIds: ["rec-1"],
            evidence: [],
            computedBasis: { measure: "rule_failures", failing: 1, analysed: 1 },
            coverage: { documentsAnalysed: 1, excluded: [], ranAfterFailed: false },
            contributions: [],
            createdAt: new Date(2026, 0, 1),
            updatedAt: new Date(2026, 0, 1),
          },
        ],
      ),
    );

    expect(sheets.map((sheet) => sheet.name)).toEqual(["Evidence", "Findings"]);
    expect(sheets[1]!.rows).toEqual([
      {
        kind: "pattern",
        statement: "1 of 1 documents fail Holds insurance.",
        documents: "contract.pdf",
        basis: "measure: rule_failures; failing: 1; analysed: 1",
      },
    ]);
  });

  it("writes no findings sheet when there are none", () => {
    expect(evidenceTableSheets(resultWith([verdict()])).map((sheet) => sheet.name)).toEqual([
      "Evidence",
    ]);
  });

  it("writes one row per rule per document with its evidence and check label", () => {
    const [evidence] = evidenceTableSheets(resultWith([verdict()]));

    expect(evidence!.rows).toEqual([
      {
        document: "contract.pdf",
        rule: "Holds insurance.",
        severity: "high",
        verdict: "pass",
        confidence: "92",
        evidence: "Public liability cover of $20m",
        location: "Section 3",
        check: "holds",
        review: "no",
        corrected: "no",
        original: "",
        rationale: "The schedule lists a policy.",
      },
    ]);
  });

  it("labels a verdict with no passage as unchecked", () => {
    const [evidence] = evidenceTableSheets(
      resultWith([verdict({ sourceRef: undefined, verdict: "na" })]),
    );

    expect(evidence!.rows[0]).toMatchObject({
      evidence: "",
      location: "",
      check: "unchecked",
      verdict: "na",
    });
  });

  it("shows the AI's original verdict beside a corrected one", () => {
    const [evidence] = evidenceTableSheets(
      resultWith([verdict({ verdict: "fail", humanCorrected: true, previous: { value: "pass" } })]),
    );

    expect(evidence!.rows[0]).toMatchObject({
      verdict: "fail",
      corrected: "yes",
      original: "pass",
    });
  });

  it("flags a verdict that needs review", () => {
    const [evidence] = evidenceTableSheets(resultWith([verdict({ needsReview: true })]));

    expect(evidence!.rows[0]).toMatchObject({ review: "yes" });
  });

  it("writes an empty verdict as blank rather than a made-up one", () => {
    const [evidence] = evidenceTableSheets(resultWith([verdict({ verdict: null })]));

    expect(evidence!.rows[0]).toMatchObject({ verdict: "" });
  });

  it("lists documents that were not analysed on their own sheet", () => {
    const sheets = evidenceTableSheets(
      resultWith(
        [verdict()],
        [
          {
            documentId: "doc-2",
            filename: "scan.pdf",
            status: "unreadable",
            error: "No text found.",
          },
        ],
      ),
    );

    expect(sheets[1]).toMatchObject({
      name: "Not analysed",
      rows: [{ document: "scan.pdf", reason: "No text found." }],
    });
  });

  it("omits the not-analysed sheet when every document was analysed", () => {
    expect(evidenceTableSheets(resultWith([verdict()]))).toHaveLength(1);
  });

  describe("a case's contributions", () => {
    const caseResult = (): AnalyseResult => ({
      ...resultWith([verdict()]),
      documents: [
        {
          recordId: "rec-1",
          documentId: "doc-1",
          filename: "contract.pdf",
          contribution: { slot: "legal", label: "Legal review", sessionId: "s-legal" },
          extracted: [],
          verdicts: [verdict()],
        },
      ],
      contributions: [
        {
          slot: "legal",
          label: "Legal review",
          state: "approved",
          sessionId: "s-legal",
          withheld: false,
          documents: [{ documentId: "doc-1", filename: "contract.pdf", analysed: true }],
        },
        { slot: "finance", label: "Finance", state: "missing", sessionId: null, withheld: false, documents: [] },
      ],
      findings: [
        {
          id: "f1",
          runId: "run-1",
          kind: "pattern",
          statement: "Both fail.",
          recordIds: ["rec-1"],
          evidence: [],
          computedBasis: { measure: "rule_failures", failing: 1 },
          coverage: { documentsAnalysed: 1, excluded: [], ranAfterFailed: [] },
          contributions: [
            { slot: "legal", label: "Legal review", sessionId: "s-legal" },
            { slot: "finance", label: "Finance", sessionId: "s-finance" },
          ],
          createdAt: new Date(2026, 0, 1),
          updatedAt: new Date(2026, 0, 1),
        } as never,
      ],
    });

    it("names the contribution beside each document's evidence", () => {
      const [evidence] = evidenceTableSheets(caseResult());

      expect(evidence!.columns.map((column) => column.key)).toContain("contribution");
      expect(evidence!.rows[0]).toMatchObject({ contribution: "Legal review (session s-legal)" });
    });

    it("lists each slot's documents on a coverage sheet, a missing slot with none", () => {
      const sheets = evidenceTableSheets(caseResult());

      expect(sheets.map((sheet) => sheet.name)).toEqual(["Evidence", "Findings", "Contributions"]);
      expect(sheets[2]!.rows).toEqual([
        { slot: "Legal review", status: "approved", session: "s-legal", documents: "contract.pdf" },
        { slot: "Finance", status: "missing", session: "", documents: "" },
      ]);
    });

    it("says on the coverage sheet when a contribution was not read because it came from another organisation", () => {
      const result = caseResult();
      result.contributions[1] = { ...result.contributions[1]!, state: "approved", withheld: true };

      expect(evidenceTableSheets(result)[2]!.rows[1]).toMatchObject({
        status: "approved (not read: another organisation)",
      });
    });

    it("names the contributions a finding drew on", () => {
      const sheets = evidenceTableSheets(caseResult());

      expect(sheets[1]!.rows[0]).toMatchObject({ contributions: "Legal review, Finance" });
    });
  });
});
