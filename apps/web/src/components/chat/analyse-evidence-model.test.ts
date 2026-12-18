import { describe, expect, it } from "vitest";
import type { AnalyseDocumentView, AnalyseVerdictView } from "@wayfinder/application";
import {
  checkLabel,
  correctionNote,
  evidenceRows,
  documentSourceLabel,
  pageOf,
  reviewCount,
  verdictLabel,
} from "./analyse-evidence-model";

const verdict = (overrides: Partial<AnalyseVerdictView> = {}): AnalyseVerdictView => ({
  ruleId: "has_abn",
  description: "States an ABN",
  severity: "medium",
  verdict: "pass",
  confidence: 0.9,
  rationale: "",
  humanCorrected: false,
  needsReview: false,
  ...overrides,
});

const document = (filename: string, verdicts: AnalyseVerdictView[]): AnalyseDocumentView => ({
  recordId: `rec-${filename}`,
  documentId: `doc-${filename}`,
  filename,
  contribution: null,
  extracted: [],
  verdicts,
});

const documents = [
  document("a.pdf", [verdict(), verdict({ ruleId: "has_insurance", needsReview: true })]),
  document("b.pdf", [verdict({ needsReview: true }), verdict({ ruleId: "has_insurance" })]),
];

describe("evidenceRows", () => {
  it("lists every verdict, document by document", () => {
    const rows = evidenceRows(documents, "all");

    expect(rows.map((row) => [row.filename, row.verdict.ruleId])).toEqual([
      ["a.pdf", "has_abn"],
      ["a.pdf", "has_insurance"],
      ["b.pdf", "has_abn"],
      ["b.pdf", "has_insurance"],
    ]);
  });

  it("filters to exactly the verdicts the server marked as needing review", () => {
    const rows = evidenceRows(documents, "review");

    expect(rows.map((row) => [row.filename, row.verdict.ruleId])).toEqual([
      ["a.pdf", "has_insurance"],
      ["b.pdf", "has_abn"],
    ]);
  });

  it("carries the ids a correction is sent with", () => {
    const [first] = evidenceRows(documents, "all");

    expect(first).toMatchObject({ recordId: "rec-a.pdf", documentId: "doc-a.pdf" });
  });
});

describe("reviewCount", () => {
  it("counts the verdicts waiting for a person", () => {
    expect(reviewCount(documents)).toBe(2);
  });
});

describe("pageOf", () => {
  const rows = Array.from({ length: 45 }, (_, index) => index);

  it("returns one page and how many there are", () => {
    expect(pageOf(rows, 0, 20)).toMatchObject({ items: rows.slice(0, 20), pageCount: 3 });
    expect(pageOf(rows, 2, 20).items).toEqual(rows.slice(40));
  });

  it("clamps a page past the end, as when a filter shrinks the list", () => {
    expect(pageOf(rows, 9, 20).page).toBe(2);
  });

  it("has one empty page for an empty list", () => {
    expect(pageOf([], 0, 20)).toEqual({ items: [], page: 0, pageCount: 1 });
  });
});

describe("verdictLabel", () => {
  it("names each verdict in plain words", () => {
    expect([ "pass", "fail", "partial", "na", null ].map((value) => verdictLabel(value as never))).toEqual([
      "Pass",
      "Fail",
      "Partial",
      "Not applicable",
      "No verdict",
    ]);
  });
});

describe("checkLabel", () => {
  it("says whether the quoted passage was found in the document", () => {
    expect(checkLabel("holds")).toBe("Quote found in the document");
    expect(checkLabel("fails")).toBe("Quote not found in the document");
    expect(checkLabel("unchecked")).toBe("No passage to check");
    expect(checkLabel(undefined)).toBe("No passage to check");
  });
});

describe("correctionNote", () => {
  it("shows the AI's original beside the corrected verdict", () => {
    const note = correctionNote(verdict({ verdict: "pass", humanCorrected: true, previous: { value: "fail" } }));

    expect(note).toBe("Corrected from Fail to Pass");
  });

  it("is absent for a verdict nobody corrected", () => {
    expect(correctionNote(verdict())).toBeNull();
  });

  it("says so when the original had no usable verdict", () => {
    const note = correctionNote(verdict({ verdict: "pass", humanCorrected: true, previous: { value: "maybe" } }));

    expect(note).toBe("Corrected from No verdict to Pass");
  });
});

describe("documentSourceLabel", () => {
  it("names the contribution a document came from, and nothing for the session's own", () => {
    const own = document("own.pdf", []);
    const contributed = { ...own, contribution: { slot: "legal", label: "Legal review", sessionId: "7c4c6c2c-8ab7" } };

    expect(documentSourceLabel(contributed)).toBe("Legal review (session 7c4c6c2c)");
    expect(documentSourceLabel(own)).toBeNull();
  });
});
