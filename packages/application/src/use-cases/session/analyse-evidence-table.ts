import type { SpreadsheetColumn, SpreadsheetSheet } from "@wayfinder/domain";
import type { AnalyseResult, AnalyseVerdictView } from "./analyse-result";

const EVIDENCE_COLUMNS: SpreadsheetColumn[] = [
  { key: "document", label: "Document" },
  { key: "rule", label: "Rule" },
  { key: "severity", label: "Severity" },
  { key: "verdict", label: "Verdict" },
  { key: "confidence", label: "Confidence (%)" },
  { key: "evidence", label: "Evidence" },
  { key: "location", label: "Location" },
  { key: "check", label: "Evidence check" },
  { key: "review", label: "Needs review" },
  { key: "corrected", label: "Corrected by a person" },
  { key: "original", label: "AI's original verdict" },
  { key: "rationale", label: "Rationale" },
];

const yesNo = (value: boolean): string => (value ? "yes" : "no");

const rowOf = (filename: string, verdict: AnalyseVerdictView): Record<string, string> => ({
  document: filename,
  rule: verdict.description,
  severity: verdict.severity,
  verdict: verdict.verdict ?? "",
  confidence: String(Math.round(verdict.confidence * 100)),
  evidence: verdict.sourceRef?.quote ?? "",
  location: verdict.sourceRef?.locator ?? "",
  check: verdict.sourceRef?.check ?? "unchecked",
  review: yesNo(verdict.needsReview),
  corrected: yesNo(verdict.humanCorrected),
  original: verdict.previous?.value ?? "",
  rationale: verdict.rationale,
});

// The evidence table (ADR-073): every verdict beside its passage and the label
// saying whether the passage was found, so the document can be read without the
// product. Documents left out are listed so the table never reads as complete
// when it is not.
export const evidenceTableSheets = (result: AnalyseResult): SpreadsheetSheet[] => {
  const evidence: SpreadsheetSheet = {
    name: "Evidence",
    columns: EVIDENCE_COLUMNS,
    rows: result.documents.flatMap((document) => document.verdicts.map((verdict) => rowOf(document.filename, verdict))),
  };
  if (result.excluded.length === 0) return [evidence];

  return [
    evidence,
    {
      name: "Not analysed",
      columns: [
        { key: "document", label: "Document" },
        { key: "reason", label: "Reason" },
      ],
      rows: result.excluded.map((document) => ({
        document: document.filename,
        reason: document.error ?? `The document was ${document.status}.`,
      })),
    },
  ];
};
