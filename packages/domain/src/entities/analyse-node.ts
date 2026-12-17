import { domainError } from "../errors/domain-error";
import { err, ok } from "../result";
import type { Result } from "../result";
import type { ExtractionFieldResult } from "./extraction-record";
import {
  buildExtractionField,
  type ExtractionField,
  type ExtractionFieldDraft,
  type ExtractionSchema,
} from "./extraction-schema";
import type { TemplateField } from "./template-field";

// A rule's verdict on one document. `na` means the rule does not apply to this
// document, which is a judgement in its own right and needs no cited passage.
export const VERDICT_VALUES = ["pass", "fail", "partial", "na"] as const;
export type Verdict = (typeof VERDICT_VALUES)[number];

export type RuleSeverity = "low" | "medium" | "high";

// One rule of the rubric. `id` doubles as the verdict field's key, so it is a
// lowercase key rather than free text.
export interface AnalyseRule {
  id: string;
  description: string;
  severity: RuleSeverity;
}

// An analyse step's config is its extraction schema and its rubric (ADR-072 §2),
// versioned with the flow like every other node's. Every member is optional
// because the config is stored as jsonb and a node is created before it is
// filled in; read each through its accessor, never directly.
export interface AnalyseNodeConfig {
  // Earlier steps whose uploads are analysed. Absent or empty means every file
  // uploaded in the session. Resolved against the flow graph at publish.
  documentSteps?: string[];
  // What to pull from each document before it is judged.
  fields?: ExtractionFieldDraft[];
  rules?: AnalyseRule[];
  // How the AI should read the documents.
  instruction?: string;
  // Confidence under which a verdict is listed for review, 0..1.
  reviewThreshold?: number;
}

export const DEFAULT_REVIEW_THRESHOLD = 0.7;

// The step output keys the engine writes itself, which a rule id may not shadow.
const DOCUMENTS_ANALYSED_KEY = "documents_analysed";
const NEEDS_REVIEW_KEY = "needs_review";

const RULE_ID_PATTERN = /^[a-z][a-z0-9_]*$/;

export const analyseRulesOf = (config: AnalyseNodeConfig): AnalyseRule[] => config.rules ?? [];

export const analyseDocumentStepsOf = (config: AnalyseNodeConfig): string[] => config.documentSteps ?? [];

export const reviewThresholdOf = (config: AnalyseNodeConfig): number => {
  const threshold = config.reviewThreshold;
  if (threshold === undefined || !Number.isFinite(threshold)) return DEFAULT_REVIEW_THRESHOLD;
  return threshold >= 0 && threshold <= 1 ? threshold : DEFAULT_REVIEW_THRESHOLD;
};

export const parseVerdict = (raw: string): Verdict | null => {
  const normalised = raw.trim().toLowerCase().replace("/", "");
  return VERDICT_VALUES.find((verdict) => verdict === normalised) ?? null;
};

// A rule as the field the adjudicator fills for each document.
export const verdictFieldFor = (rule: AnalyseRule): TemplateField => ({
  key: rule.id,
  label: rule.description,
  type: "verdict",
  options: [...VERDICT_VALUES],
  optional: false,
  raw: rule.id,
});

const validateRules = (rules: AnalyseRule[], fieldKeys: Set<string>): Result<AnalyseRule[]> => {
  if (rules.length === 0) {
    return err(domainError("VALIDATION_FAILED", "An analyse step needs at least one rule to judge documents against."));
  }
  const seen = new Set<string>();
  for (const rule of rules) {
    if (!RULE_ID_PATTERN.test(rule.id)) {
      return err(
        domainError("VALIDATION_FAILED", `Rule id "${rule.id}" must be lowercase letters, digits and underscores, starting with a letter.`),
      );
    }
    if (rule.description.trim().length === 0) {
      return err(domainError("VALIDATION_FAILED", `Rule "${rule.id}" needs a description saying what it checks.`));
    }
    if (seen.has(rule.id)) {
      return err(domainError("VALIDATION_FAILED", `Rule id "${rule.id}" is used more than once.`));
    }
    if (rule.id === DOCUMENTS_ANALYSED_KEY || rule.id === NEEDS_REVIEW_KEY) {
      return err(domainError("VALIDATION_FAILED", `Rule id "${rule.id}" is reserved for a count the step reports.`));
    }
    if (fieldKeys.has(rule.id)) {
      return err(domainError("VALIDATION_FAILED", `Rule id "${rule.id}" is also the key of an extracted field.`));
    }
    seen.add(rule.id);
  }
  return ok(rules);
};

// What the step writes to its step output when its run settles: two counts and
// one tally per rule. These are what a later step can reference and what an
// approval named on this step shows its approver.
export const analyseOutputFields = (config: AnalyseNodeConfig): TemplateField[] => [
  { key: DOCUMENTS_ANALYSED_KEY, label: "Documents analysed", type: "number", optional: false, raw: DOCUMENTS_ANALYSED_KEY },
  { key: NEEDS_REVIEW_KEY, label: "Verdicts needing review", type: "number", optional: false, raw: NEEDS_REVIEW_KEY },
  ...analyseRulesOf(config).map(
    (rule): TemplateField => ({ key: rule.id, label: rule.description, type: "text", optional: false, raw: rule.id }),
  ),
];

// The extraction schema an analyse step's `extract` stage reads: the fields
// alone. The rules are deliberately not part of it, so a version that changes
// only the rules leaves the extract digest unchanged and its receipts valid
// (ADR-072 §4).
export const analyseExtractionSchema = (config: AnalyseNodeConfig): Result<ExtractionSchema> => {
  const drafts = config.fields ?? [];
  if (drafts.length === 0) {
    return err(domainError("VALIDATION_FAILED", "An analyse step needs at least one field to pull from each document."));
  }

  const fields: ExtractionField[] = [];
  for (const draft of drafts) {
    const built = buildExtractionField(draft);
    if (built.error) return built;
    fields.push(built.data);
  }

  const rules = validateRules(analyseRulesOf(config), new Set(fields.map((field) => field.field.key)));
  if (rules.error) return rules;

  return ok({
    fields,
    input: {
      cardinality: "one_per_file",
      selectionCriteria: null,
      guidance: config.instruction?.trim() ?? "",
      autoAnalyse: false,
    },
    output: {
      format: "xlsx",
      outputTemplate: null,
      instruction: "",
      generateSummary: false,
      summaryTemplate: null,
      contextDocs: [],
    },
  });
};

// Whether a verdict is listed for a reviewer (ADR-073): its citation did not
// hold or is missing, the model was unsure, or the verdict is ambiguous. A
// `na` verdict needs no passage, so a missing one does not count against it.
export const needsReview = (result: ExtractionFieldResult, threshold: number): boolean => {
  // A person's decision is the review; its original evidence is kept in `previous`.
  if (result.provenance === "human_corrected") return false;
  if (result.confidence < threshold) return true;
  const verdict = parseVerdict(result.value);
  if (verdict === "partial") return true;
  if (verdict === "na") return false;
  return result.sourceRef?.check !== "holds";
};
