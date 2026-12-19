import type { AnalyseRule, RuleSeverity, Verdict } from "./analyse-node";
import type { ContributionCoverage } from "./contribution-documents";
import type { ExtractionDocument } from "./extraction-document";
import type { ExtractionFieldResult, PreviousFieldFinding } from "./extraction-record";
import type { ExtractionRun } from "./extraction-run";
import type { FieldSourceRef } from "./field-provenance";
import type { Finding } from "./finding";

// What a case-wide or single-session analysis shows a person (ADR-072, ADR-076).
// Defined here, not beside the use case that builds it, because the web app
// renders it and may not import the application layer (ADR-079 §2).

export interface AnalyseVerdictView {
  ruleId: string;
  description: string;
  severity: RuleSeverity;
  verdict: Verdict | null;
  confidence: number;
  rationale: string;
  sourceRef?: FieldSourceRef;
  // What a person's correction replaced, so the original finding stays visible.
  previous?: PreviousFieldFinding;
  humanCorrected: boolean;
  needsReview: boolean;
}

// Where a case-wide analysis's document or finding came from: the slot and the
// session that filled it (ADR-076).
export interface ContributionView {
  slot: string;
  label: string;
  sessionId: string;
}

export type AnalyseFindingView = Finding & { contributions: ContributionView[] };

export interface AnalyseDocumentView {
  recordId: string;
  documentId: string;
  filename: string;
  // Null for a document of the analysing session's own.
  contribution: ContributionView | null;
  extracted: ExtractionFieldResult[];
  verdicts: AnalyseVerdictView[];
}

export interface AnalyseExcludedDocument {
  documentId: string;
  filename: string;
  status: ExtractionDocument["status"];
  error: string | null;
}

export interface AnalyseResult {
  run: Pick<
    ExtractionRun,
    | "id"
    | "status"
    | "flowVersionId"
    | "stages"
    | "modelStamp"
    | "doneCount"
    | "failedCount"
    | "unreadableCount"
  >;
  rules: AnalyseRule[];
  reviewThreshold: number;
  documents: AnalyseDocumentView[];
  // Coverage: the documents that were not analysed, and why.
  excluded: AnalyseExcludedDocument[];
  // Coverage by contribution: each slot the step reads and the documents it
  // supplied, a missing slot included with none.
  contributions: ContributionCoverage[];
  // What holds across documents, computed rather than judged (ADR-074).
  findings: AnalyseFindingView[];
}
