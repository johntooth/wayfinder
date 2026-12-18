import { parseVerdict, type EvidenceCheck, type Verdict } from "@wayfinder/domain";
import type { AnalyseDocumentView, AnalyseVerdictView } from "@wayfinder/application";

export type EvidenceFilter = "all" | "review";

export interface EvidenceRow {
  recordId: string;
  documentId: string;
  filename: string;
  source: string | null;
  verdict: AnalyseVerdictView;
}

// One row per rule per document. The review filter keeps what the server marked
// as needing review, which is the domain's own predicate, so the table and the
// step's `needs_review` count can never disagree.
export const evidenceRows = (documents: AnalyseDocumentView[], filter: EvidenceFilter): EvidenceRow[] =>
  documents.flatMap((document) =>
    document.verdicts
      .filter((verdict) => filter === "all" || verdict.needsReview)
      .map((verdict) => ({
        recordId: document.recordId,
        documentId: document.documentId,
        filename: document.filename,
        source: documentSourceLabel(document),
        verdict,
      })),
  );

// Where a case-wide analysis's document came from; null for the session's own.
export const documentSourceLabel = (document: Pick<AnalyseDocumentView, "contribution">): string | null =>
  document.contribution ? `${document.contribution.label} (session ${document.contribution.sessionId.slice(0, 8)})` : null;

export const reviewCount = (documents: AnalyseDocumentView[]): number => evidenceRows(documents, "review").length;

export const pageOf = <T>(items: T[], page: number, pageSize: number) => {
  const pageCount = Math.max(1, Math.ceil(items.length / pageSize));
  const clamped = Math.min(Math.max(page, 0), pageCount - 1);
  return { items: items.slice(clamped * pageSize, (clamped + 1) * pageSize), page: clamped, pageCount };
};

const VERDICT_LABELS: Record<Verdict, string> = {
  pass: "Pass",
  fail: "Fail",
  partial: "Partial",
  na: "Not applicable",
};

export const verdictLabel = (verdict: Verdict | null): string => (verdict ? VERDICT_LABELS[verdict] : "No verdict");

export const checkLabel = (check: EvidenceCheck | undefined): string => {
  if (check === "holds") return "Quote found in the document";
  if (check === "fails") return "Quote not found in the document";
  return "No passage to check";
};

// What the correction replaced, so a reviewer reading the table sees the AI's
// original beside the value now standing.
export const correctionNote = (verdict: AnalyseVerdictView): string | null => {
  if (!verdict.humanCorrected || !verdict.previous) return null;
  return `Corrected from ${verdictLabel(parseVerdict(verdict.previous.value))} to ${verdictLabel(verdict.verdict)}`;
};
