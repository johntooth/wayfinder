import type { AnalyseDocumentView, AnalyseResult, ContributionView } from "@wayfinder/application";
import type { FieldSourceRef, FindingBasis, FindingCoverage, FindingKind } from "@wayfinder/domain";

type FindingOf = AnalyseResult["findings"][number];

export interface FindingDocumentLink {
  recordId: string;
  documentId: string;
  filename: string;
}

export interface FindingView {
  id: string;
  kind: FindingKind;
  kindLabel: string;
  statement: string;
  basis: { name: string; value: string }[];
  documents: FindingDocumentLink[];
  evidence: FieldSourceRef[];
  coverage: string;
  // The contributions a finding drew on, empty when it rests on the session's own documents.
  contributions: string[];
}

const KIND_LABELS: Record<FindingKind, string> = {
  pattern: "Pattern",
  trend: "Trend",
  relationship: "Relationship",
  outlier: "Outlier",
};

// The session is named by its short id, which is enough to find it in a case.
export const contributionLabel = (contribution: ContributionView): string =>
  `${contribution.label} (session ${contribution.sessionId.slice(0, 8)})`;

export const findingKindLabel = (kind: FindingKind): string => KIND_LABELS[kind];

const basisValue = (name: string, value: string | number | string[]): string => {
  if (Array.isArray(value)) return value.join(", ");
  return name === "measure" ? String(value).replaceAll("_", " ") : String(value);
};

// Every number a finding states is among these (ADR-074); showing them beside
// the statement lets a reader check the wording against the computation.
export const basisLines = (basis: FindingBasis): { name: string; value: string }[] =>
  Object.entries(basis).map(([name, value]) => ({ name, value: basisValue(name, value) }));

const documentsWord = (count: number): string => `${count} document${count === 1 ? "" : "s"}`;

export const coverageNote = (coverage: FindingCoverage): string => {
  const parts = [`Based on ${documentsWord(coverage.documentsAnalysed)}.`];
  if (coverage.excluded.length > 0) {
    parts.push(
      `Left out: ${coverage.excluded.map((document) => `${document.filename} (${document.reason})`).join(", ")}.`,
    );
  }
  if (coverage.ranAfterFailed.length > 0) {
    parts.push(
      `Ran after a failed ${coverage.ranAfterFailed.join(", ")} stage, so some verdicts may be missing.`,
    );
  }
  return parts.join(" ");
};

export const findingViews = (
  findings: FindingOf[],
  documents: Pick<AnalyseDocumentView, "recordId" | "documentId" | "filename">[],
): FindingView[] =>
  findings.map((finding) => ({
    id: finding.id,
    kind: finding.kind,
    kindLabel: findingKindLabel(finding.kind),
    statement: finding.statement,
    basis: basisLines(finding.computedBasis),
    documents: finding.recordIds.flatMap((recordId): FindingDocumentLink[] => {
      const document = documents.find((candidate) => candidate.recordId === recordId);
      return document
        ? [{ recordId, documentId: document.documentId, filename: document.filename }]
        : [];
    }),
    evidence: finding.evidence,
    coverage: coverageNote(finding.coverage),
    contributions: finding.contributions.map(contributionLabel),
  }));

export interface ContributionCoverageView {
  slot: string;
  label: string;
  status: string;
  summary: string;
}

// One line per contribution the step reads. A slot that supplied nothing says so
// rather than disappearing, so a pattern over a partial case reads as partial.
export const contributionCoverageViews = (coverage: AnalyseResult["contributions"]): ContributionCoverageView[] =>
  coverage.map((entry) => {
    const analysed = entry.documents.filter((document) => document.analysed);
    const left = entry.documents.filter((document) => !document.analysed);
    const status = `${entry.state.charAt(0).toUpperCase()}${entry.state.slice(1)}`;
    if (entry.withheld) {
      return {
        slot: entry.slot,
        label: entry.label,
        status,
        summary: "Its documents were not read: it comes from another organisation that has not allowed case analysis.",
      };
    }
    if (entry.documents.length === 0) {
      return {
        slot: entry.slot,
        label: entry.label,
        status,
        summary: "Nothing was supplied, so this contribution is not part of the analysis.",
      };
    }
    const parts = [
      `${analysed.length} of ${documentsWord(entry.documents.length)} analysed${analysed.length > 0 ? `: ${analysed.map((document) => document.filename).join(", ")}` : ""}.`,
    ];
    if (left.length > 0) parts.push(`Not analysed: ${left.map((document) => document.filename).join(", ")}.`);
    return { slot: entry.slot, label: entry.label, status, summary: parts.join(" ") };
  });
