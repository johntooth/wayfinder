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
// What to look for across the documents once each has its verdicts (ADR-074 §2).
// Absent means the step looks for no findings and declares no `findings` stage.
export interface FindingsConfig {
  // The share of documents (0..1) a pattern or a relationship must reach.
  threshold?: number;
  // The fewest documents a finding may be drawn from.
  minimumDocuments?: number;
  // A numeric field that rises or falls across documents ordered by another field.
  trends?: { fieldKey: string; orderByKey: string }[];
  // Two rules that fail together.
  relationships?: { firstRuleId: string; secondRuleId: string }[];
  // Numeric fields in which a document far from the rest is reported.
  outlierFieldKeys?: string[];
}

export type ContributionDocumentKind = "upload" | "generated";

// A slot of the flow whose contributing sessions' documents the step also
// analyses (ADR-076, ADR-072 consequences). Absent kinds mean both.
export interface ContributionDocumentSource {
  slot: string;
  kinds?: ContributionDocumentKind[];
}

export interface AnalyseNodeConfig {
  // Earlier steps whose uploads are analysed. Absent or empty means every file
  // uploaded in the session, unless `contributions` names slots, in which case
  // it means none of this session's own. Resolved against the flow graph at publish.
  documentSteps?: string[];
  // Slots whose contributions' documents are analysed alongside.
  contributions?: ContributionDocumentSource[];
  // What to pull from each document before it is judged.
  fields?: ExtractionFieldDraft[];
  rules?: AnalyseRule[];
  // How the AI should read the documents.
  instruction?: string;
  // Confidence under which a verdict is listed for review, 0..1.
  reviewThreshold?: number;
  findings?: FindingsConfig;
}

export const DEFAULT_REVIEW_THRESHOLD = 0.7;

// The step output keys the engine writes itself, which a rule id may not shadow.
const DOCUMENTS_ANALYSED_KEY = "documents_analysed";
const NEEDS_REVIEW_KEY = "needs_review";

const RULE_ID_PATTERN = /^[a-z][a-z0-9_]*$/;

export const analyseRulesOf = (config: AnalyseNodeConfig): AnalyseRule[] => config.rules ?? [];

export const findingsOf = (config: AnalyseNodeConfig): FindingsConfig | null =>
  config.findings ?? null;

export const analyseContributionsOf = (config: AnalyseNodeConfig): ContributionDocumentSource[] =>
  config.contributions ?? [];

export const contributionKindsOf = (source: ContributionDocumentSource): ContributionDocumentKind[] =>
  source.kinds && source.kinds.length > 0 ? source.kinds : ["upload", "generated"];

export const analyseDocumentStepsOf = (config: AnalyseNodeConfig): string[] =>
  config.documentSteps ?? [];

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
    return err(
      domainError(
        "VALIDATION_FAILED",
        "An analyse step needs at least one rule to judge documents against.",
      ),
    );
  }
  const seen = new Set<string>();
  for (const rule of rules) {
    if (!RULE_ID_PATTERN.test(rule.id)) {
      return err(
        domainError(
          "VALIDATION_FAILED",
          `Rule id "${rule.id}" must be lowercase letters, digits and underscores, starting with a letter.`,
        ),
      );
    }
    if (rule.description.trim().length === 0) {
      return err(
        domainError(
          "VALIDATION_FAILED",
          `Rule "${rule.id}" needs a description saying what it checks.`,
        ),
      );
    }
    if (seen.has(rule.id)) {
      return err(domainError("VALIDATION_FAILED", `Rule id "${rule.id}" is used more than once.`));
    }
    if (rule.id === DOCUMENTS_ANALYSED_KEY || rule.id === NEEDS_REVIEW_KEY) {
      return err(
        domainError(
          "VALIDATION_FAILED",
          `Rule id "${rule.id}" is reserved for a count the step reports.`,
        ),
      );
    }
    if (fieldKeys.has(rule.id)) {
      return err(
        domainError(
          "VALIDATION_FAILED",
          `Rule id "${rule.id}" is also the key of an extracted field.`,
        ),
      );
    }
    seen.add(rule.id);
  }
  return ok(rules);
};

const validateContributions = (config: AnalyseNodeConfig): Result<void> => {
  const seen = new Set<string>();
  for (const source of analyseContributionsOf(config)) {
    if (source.slot.trim() === "") {
      return err(domainError("VALIDATION_FAILED", "Each contribution an analyse step reads needs a slot."));
    }
    if (seen.has(source.slot)) {
      return err(domainError("VALIDATION_FAILED", `The "${source.slot}" slot is named more than once.`));
    }
    seen.add(source.slot);
  }
  return ok(undefined);
};

const validateFindings = (
  config: AnalyseNodeConfig,
  fieldKeys: Set<string>,
  ruleIds: Set<string>,
): Result<void> => {
  const findings = findingsOf(config);
  if (!findings) return ok(undefined);
  const refuse = (message: string) => err(domainError("VALIDATION_FAILED", message));

  if (findings.threshold !== undefined && !(findings.threshold > 0 && findings.threshold <= 1)) {
    return refuse("The findings threshold must be above 0 and at most 1.");
  }
  if (
    findings.minimumDocuments !== undefined &&
    !(Number.isInteger(findings.minimumDocuments) && findings.minimumDocuments >= 2)
  ) {
    return refuse("Findings need at least two documents to be drawn from.");
  }
  for (const trend of findings.trends ?? []) {
    for (const key of [trend.fieldKey, trend.orderByKey]) {
      if (!fieldKeys.has(key))
        return refuse(`The trend refers to "${key}", which is not a field this step extracts.`);
    }
    if (trend.fieldKey === trend.orderByKey)
      return refuse("A trend cannot order a field by itself.");
  }
  for (const relationship of findings.relationships ?? []) {
    for (const id of [relationship.firstRuleId, relationship.secondRuleId]) {
      if (!ruleIds.has(id))
        return refuse(`The relationship refers to "${id}", which is not one of this step's rules.`);
    }
    if (relationship.firstRuleId === relationship.secondRuleId)
      return refuse("A relationship needs two different rules, not a rule with itself.");
  }
  for (const key of findings.outlierFieldKeys ?? []) {
    if (!fieldKeys.has(key))
      return refuse(
        `The outlier check refers to "${key}", which is not a field this step extracts.`,
      );
  }
  return ok(undefined);
};

// What the step writes to its step output when its run settles: two counts and
// one tally per rule. These are what a later step can reference and what an
// approval named on this step shows its approver.
export const analyseOutputFields = (config: AnalyseNodeConfig): TemplateField[] => [
  {
    key: DOCUMENTS_ANALYSED_KEY,
    label: "Documents analysed",
    type: "number",
    optional: false,
    raw: DOCUMENTS_ANALYSED_KEY,
  },
  {
    key: NEEDS_REVIEW_KEY,
    label: "Verdicts needing review",
    type: "number",
    optional: false,
    raw: NEEDS_REVIEW_KEY,
  },
  ...analyseRulesOf(config).map(
    (rule): TemplateField => ({
      key: rule.id,
      label: rule.description,
      type: "text",
      optional: false,
      raw: rule.id,
    }),
  ),
];

// The extraction schema an analyse step's `extract` stage reads: the fields
// alone. The rules are deliberately not part of it, so a version that changes
// only the rules leaves the extract digest unchanged and its receipts valid
// (ADR-072 §4).
export const analyseExtractionSchema = (config: AnalyseNodeConfig): Result<ExtractionSchema> => {
  const drafts = config.fields ?? [];
  if (drafts.length === 0) {
    return err(
      domainError(
        "VALIDATION_FAILED",
        "An analyse step needs at least one field to pull from each document.",
      ),
    );
  }

  const fields: ExtractionField[] = [];
  for (const draft of drafts) {
    const built = buildExtractionField(draft);
    if (built.error) return built;
    fields.push(built.data);
  }

  const fieldKeys = new Set(fields.map((field) => field.field.key));
  const rules = validateRules(analyseRulesOf(config), fieldKeys);
  if (rules.error) return rules;
  const contributions = validateContributions(config);
  if (contributions.error) return contributions;
  const findings = validateFindings(config, fieldKeys, new Set(rules.data.map((rule) => rule.id)));
  if (findings.error) return findings;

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
