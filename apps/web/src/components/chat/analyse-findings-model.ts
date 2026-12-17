import type { AnalyseDocumentView, AnalyseResult } from "@wayfinder/application";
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
}

const KIND_LABELS: Record<FindingKind, string> = {
  pattern: "Pattern",
  trend: "Trend",
  relationship: "Relationship",
  outlier: "Outlier",
};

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
  }));
