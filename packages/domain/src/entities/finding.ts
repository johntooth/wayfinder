import { domainError } from "../errors/domain-error";
import { err, ok } from "../result";
import type { Result } from "../result";
import type { FieldSourceRef } from "./field-provenance";
import type { RunStageName } from "./run-stage";

export const FINDING_KINDS = ["pattern", "trend", "relationship", "outlier"] as const;
export type FindingKind = (typeof FINDING_KINDS)[number];

// The computation a finding rests on, and its numbers (ADR-074 §1). The model is
// handed this and nothing else, so every figure a statement may use is in it.
export type FindingBasis = Record<string, string | number | string[]>;

// What detection produces: the records a finding spans, the passages it rests on
// and its basis, before any wording or coverage is attached.
export interface FindingCandidate {
  kind: FindingKind;
  recordIds: string[];
  evidence: FieldSourceRef[];
  computedBasis: FindingBasis;
}

export interface ExcludedDocument {
  documentId: string;
  filename: string;
  reason: string;
}

// Which documents a finding was drawn from and which were left out, so a pattern
// over a partial corpus says so (ADR-074 §4).
export interface FindingCoverage {
  documentsAnalysed: number;
  excluded: ExcludedDocument[];
  ranAfterFailed: RunStageName[];
}

export interface NewFinding extends FindingCandidate {
  statement: string;
  coverage: FindingCoverage;
}

export interface Finding extends NewFinding {
  id: string;
  runId: string;
  createdAt: Date;
  updatedAt: Date;
}

// A finding that cites no records is not a finding (ADR-074 §4).
export const refuseUncitedFinding = (candidate: FindingCandidate): Result<FindingCandidate> =>
  candidate.recordIds.length === 0
    ? err(domainError("VALIDATION_FAILED", "A finding must cite the records it spans."))
    : ok(candidate);

const NUMBER_PATTERN = /\d[\d,]*(?:\.\d+)?/g;

const numbersIn = (text: string): number[] =>
  (text.match(NUMBER_PATTERN) ?? []).map((token) => Number(token.replace(/,/g, "")));

const allowedNumbers = (basis: FindingBasis): Set<number> => {
  const allowed = new Set<number>();
  for (const value of Object.values(basis)) {
    if (typeof value === "number") allowed.add(value);
    else
      for (const text of Array.isArray(value) ? value : [value])
        for (const found of numbersIn(text)) allowed.add(found);
  }
  return allowed;
};

// True when a statement carries a figure the basis does not: the model has
// counted or invented something, and its wording is not used (ADR-074 §3).
export const statementIntroducesNumbers = (statement: string, basis: FindingBasis): boolean => {
  const allowed = allowedNumbers(basis);
  return numbersIn(statement).some((found) => !allowed.has(found));
};

const text = (basis: FindingBasis, key: string): string => String(basis[key] ?? "");

// The statement written from the basis alone, used when the model's wording is
// unavailable or introduces a figure the basis does not hold.
export const describeFinding = (candidate: FindingCandidate): string => {
  const basis = candidate.computedBasis;
  switch (basis.measure) {
    case "rule_failures":
      return `${text(basis, "failing")} of ${text(basis, "applicable")} applicable documents (${text(basis, "sharePercent")}%) fail the rule “${text(basis, "ruleDescription")}”.`;
    case "shared_value":
      return `${text(basis, "count")} of ${text(basis, "applicable")} documents (${text(basis, "sharePercent")}%) give “${text(basis, "value")}” for ${text(basis, "fieldKey")}.`;
    case "recurring_wording":
      return `${text(basis, "count")} of ${text(basis, "applicable")} documents (${text(basis, "sharePercent")}%) use near-identical wording for the rule “${text(basis, "ruleDescription")}”.`;
    case "monotone_trend":
      return `${text(basis, "fieldKey")} ${basis.direction === "increasing" ? "rises" : "falls"} from ${text(basis, "first")} to ${text(basis, "last")} across ${text(basis, "documents")} documents ordered by ${text(basis, "orderByKey")}.`;
    case "co_failure":
      return `Of ${text(basis, "firstFailing")} documents failing “${text(basis, "firstRuleDescription")}”, ${text(basis, "bothFailing")} also fail “${text(basis, "secondRuleDescription")}”; it fails in ${text(basis, "secondFailingWithoutFirst")} others.`;
    case "modified_z_score":
      return `${text(basis, "fieldKey")} is ${text(basis, "value")} in one document, far from the median of ${text(basis, "median")} across ${text(basis, "documents")} documents.`;
    default:
      return `A ${candidate.kind} spans ${candidate.recordIds.length} documents.`;
  }
};
