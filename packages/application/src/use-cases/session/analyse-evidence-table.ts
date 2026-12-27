import type { Finding, SpreadsheetColumn, SpreadsheetSheet } from "@wayfinder/domain";
import type { AnalyseDocumentView, AnalyseResult, AnalyseVerdictView } from "./analyse-result";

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

const contributionText = (contribution: AnalyseDocumentView["contribution"]): string =>
  contribution ? `${contribution.label} (session ${contribution.sessionId})` : "";

const rowOf = (document: AnalyseDocumentView, verdict: AnalyseVerdictView, withContribution: boolean): Record<string, string> => ({
  document: document.filename,
  ...(withContribution ? { contribution: contributionText(document.contribution) } : {}),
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

const contributionsSheet = (result: AnalyseResult): SpreadsheetSheet => ({
  name: "Contributions",
  columns: [
    { key: "slot", label: "Contribution" },
    { key: "status", label: "Status" },
    { key: "session", label: "Session" },
    { key: "documents", label: "Documents" },
  ],
  rows: result.contributions.map((coverage) => ({
    slot: coverage.label,
    status: coverage.withheld ? `${coverage.state} (not read: another organisation)` : coverage.state,
    session: coverage.sessionId ?? "",
    documents: coverage.documents.map((document) => document.filename).join(", "),
  })),
});

const findingsSheet = (result: AnalyseResult): SpreadsheetSheet => {
  const withContribution = result.contributions.length > 0;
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
      ...(withContribution ? [{ key: "contributions", label: "Contributions" }] : []),
    ],
    rows: result.findings.map((finding) => ({
      kind: finding.kind,
      statement: finding.statement,
      documents: finding.recordIds
        .map((recordId) => filenames.get(recordId) ?? recordId)
        .join(", "),
      basis: basisText(finding.computedBasis),
      ...(withContribution
        ? { contributions: finding.contributions.map((contribution) => contribution.label).join(", ") }
        : {}),
    })),
  };
};

// The evidence table (ADR-073): every verdict beside its passage and the label
// saying whether the passage was found, so the document can be read without the
// product. Findings follow the verdicts. Documents left out are listed so the table never reads as complete
// when it is not.
export const evidenceTableSheets = (result: AnalyseResult): SpreadsheetSheet[] => {
  const withContribution = result.contributions.length > 0;
  const evidence: SpreadsheetSheet = {
    name: "Evidence",
    columns: withContribution
      ? [EVIDENCE_COLUMNS[0]!, { key: "contribution", label: "Contribution" }, ...EVIDENCE_COLUMNS.slice(1)]
      : EVIDENCE_COLUMNS,
    rows: result.documents.flatMap((document) =>
      document.verdicts.map((verdict) => rowOf(document, verdict, withContribution)),
    ),
  };
  const sheets = [evidence];
  if (result.findings.length > 0) sheets.push(findingsSheet(result));
  if (withContribution) sheets.push(contributionsSheet(result));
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
