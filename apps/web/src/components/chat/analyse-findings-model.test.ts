import { describe, expect, it } from "vitest";
import type { AnalyseResult } from "@wayfinder/application";
import { basisLines, coverageNote, findingKindLabel, findingViews } from "./analyse-findings-model";

type FindingOf = AnalyseResult["findings"][number];

const finding = (overrides: Partial<FindingOf> = {}): FindingOf => ({
  id: "f1",
  runId: "run-1",
  kind: "pattern",
  statement: "3 of 5 documents fail the insurance rule.",
  recordIds: ["rec-1", "rec-2", "rec-gone"],
  evidence: [{ documentId: "d1", locator: "p2", quote: "No cover." }],
  computedBasis: { measure: "rule_failures", failing: 3, analysed: 5, records: ["rec-1", "rec-2"] },
  coverage: { documentsAnalysed: 5, excluded: [], ranAfterFailed: [] },
  createdAt: new Date(2026, 0, 1),
  updatedAt: new Date(2026, 0, 1),
  ...overrides,
});

const documents = [
  { recordId: "rec-1", documentId: "d1", filename: "alpha.pdf" },
  { recordId: "rec-2", documentId: "d2", filename: "beta.pdf" },
];

describe("findingKindLabel", () => {
  it("names each kind of finding in plain words", () => {
    expect(findingKindLabel("pattern")).toBe("Pattern");
    expect(findingKindLabel("trend")).toBe("Trend");
    expect(findingKindLabel("relationship")).toBe("Relationship");
    expect(findingKindLabel("outlier")).toBe("Outlier");
  });
});

describe("basisLines", () => {
  it("lists every computed figure by name so the statement can be checked against it", () => {
    expect(
      basisLines({ measure: "rule_failures", failing: 3, analysed: 5, rules: ["a", "b"] }),
    ).toEqual([
      { name: "measure", value: "rule failures" },
      { name: "failing", value: "3" },
      { name: "analysed", value: "5" },
      { name: "rules", value: "a, b" },
    ]);
  });
});

describe("findingViews", () => {
  it("links a finding to the documents it spans by filename, skipping records no longer present", () => {
    const [view] = findingViews([finding()], documents);

    expect(view!.documents).toEqual([
      { recordId: "rec-1", documentId: "d1", filename: "alpha.pdf" },
      { recordId: "rec-2", documentId: "d2", filename: "beta.pdf" },
    ]);
    expect(view!.kindLabel).toBe("Pattern");
    expect(view!.statement).toBe("3 of 5 documents fail the insurance rule.");
    expect(view!.evidence).toEqual([{ documentId: "d1", locator: "p2", quote: "No cover." }]);
  });
});

describe("coverageNote", () => {
  it("says how many documents the finding rests on", () => {
    expect(coverageNote(finding().coverage)).toBe("Based on 5 documents.");
    expect(coverageNote({ documentsAnalysed: 1, excluded: [], ranAfterFailed: [] })).toBe(
      "Based on 1 document.",
    );
  });

  it("names the documents left out and any stage that ran after a failed one", () => {
    expect(
      coverageNote({
        documentsAnalysed: 4,
        excluded: [{ documentId: "d9", filename: "gamma.pdf", reason: "unreadable" }],
        ranAfterFailed: ["adjudicate"],
      }),
    ).toBe(
      "Based on 4 documents. Left out: gamma.pdf (unreadable). Ran after a failed adjudicate stage, so some verdicts may be missing.",
    );
  });
});
