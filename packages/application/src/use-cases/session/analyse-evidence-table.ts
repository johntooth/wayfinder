import type { Finding, SpreadsheetColumn, SpreadsheetSheet } from "@wayfinder/domain";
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

const basisText = (basis: Finding["computedBasis"]): string =>
  Object.entries(basis)
    .map(([name, value]) => `${name}: ${Array.isArray(value) ? value.join(", ") : value}`)
    .join("; ");

const findingsSheet = (result: AnalyseResult): SpreadsheetSheet => {
  const filenames = new Map(
    result.documents.map((document) => [document.recordId, document.filename]),
  );
  return {
    name: "Findings",
    columns: [
      { key: "kind", label: "Kind" },
      { key: "statement", label: "Finding" },
      { key: "documents", label: "Documents" },
      { key: "basis", label: "Computed from" },
    ],
    rows: result.findings.map((finding) => ({
      kind: finding.kind,
      statement: finding.statement,
      documents: finding.recordIds
        .map((recordId) => filenames.get(recordId) ?? recordId)
        .join(", "),
      basis: basisText(finding.computedBasis),
    })),
  };
};

// The evidence table (ADR-073): every verdict beside its passage and the label
// saying whether the passage was found, so the document can be read without the
// product. Findings follow the verdicts. Documents left out are listed so the table never reads as complete
// when it is not.
export const evidenceTableSheets = (result: AnalyseResult): SpreadsheetSheet[] => {
  const evidence: SpreadsheetSheet = {
    name: "Evidence",
    columns: EVIDENCE_COLUMNS,
    rows: result.documents.flatMap((document) =>
      document.verdicts.map((verdict) => rowOf(document.filename, verdict)),
    ),
  };
  const sheets = [evidence];
  if (result.findings.length > 0) sheets.push(findingsSheet(result));
  if (result.excluded.length === 0) return sheets;

  return [
    ...sheets,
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
