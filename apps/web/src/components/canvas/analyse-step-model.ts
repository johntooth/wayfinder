import {
  analyseContributionsOf,
  analyseExtractionSchema,
  analyseRulesOf,
  buildExtractionField,
  contributionKindsOf,
  DEFAULT_FINDING_THRESHOLD,
  DEFAULT_MINIMUM_DOCUMENTS,
  DEFAULT_REVIEW_THRESHOLD,
  deriveFieldKey,
  findingsOf,
  reviewThresholdOf,
  type AnalyseNodeConfig,
  type AnalyseRule,
  type ContributionDocumentSource,
  type FindingsConfig,
  type RuleSeverity,
} from "@wayfinder/domain";
import {
  emptyExtractionField,
  extractionFieldToDraft,
  templateFieldToModel,
  type ExtractionFieldModel,
} from "@/components/extraction/extraction-editor-model";

// A rule row in the panel. `id` is blank for a rule not yet saved; a saved rule
// keeps its id when its wording changes, because verdicts and receipts are
// keyed by it.
export interface AnalyseRuleRow {
  id: string;
  description: string;
  severity: RuleSeverity;
}

export interface TrendRow {
  fieldKey: string;
  orderByKey: string;
}

export interface RelationshipRow {
  firstRuleId: string;
  secondRuleId: string;
}

// What to look for across documents (ADR-074). Off by default: a step that asks
// for no findings declares no findings stage.
export interface FindingsForm {
  enabled: boolean;
  thresholdPercent: string;
  minimumDocuments: string;
  trends: TrendRow[];
  relationships: RelationshipRow[];
  outlierFieldKeys: string[];
}

// A slot of this flow whose contributing sessions' documents the step reads.
export interface ContributionRow {
  slot: string;
  uploads: boolean;
  generated: boolean;
}

export interface AnalyseForm {
  documentStepIds: string[];
  contributions: ContributionRow[];
  fields: ExtractionFieldModel[];
  rules: AnalyseRuleRow[];
  instruction: string;
  reviewThresholdPercent: string;
  findings: FindingsForm;
}

export const emptyFindingsForm = (): FindingsForm => ({
  enabled: false,
  thresholdPercent: String(Math.round(DEFAULT_FINDING_THRESHOLD * 100)),
  minimumDocuments: String(DEFAULT_MINIMUM_DOCUMENTS),
  trends: [],
  relationships: [],
  outlierFieldKeys: [],
});

export const emptyRuleRow = (): AnalyseRuleRow => ({ id: "", description: "", severity: "medium" });

export const emptyAnalyseForm = (): AnalyseForm => ({
  documentStepIds: [],
  contributions: [],
  fields: [emptyExtractionField()],
  rules: [emptyRuleRow()],
  instruction: "",
  reviewThresholdPercent: String(Math.round(DEFAULT_REVIEW_THRESHOLD * 100)),
  findings: emptyFindingsForm(),
});

const findingsFormFrom = (findings: FindingsConfig | null): FindingsForm => {
  if (!findings) return emptyFindingsForm();
  const defaults = emptyFindingsForm();
  return {
    enabled: true,
    thresholdPercent:
      findings.threshold === undefined
        ? defaults.thresholdPercent
        : String(Math.round(findings.threshold * 100)),
    minimumDocuments:
      findings.minimumDocuments === undefined
        ? defaults.minimumDocuments
        : String(findings.minimumDocuments),
    trends: (findings.trends ?? []).map((trend) => ({ ...trend })),
    relationships: (findings.relationships ?? []).map((relationship) => ({ ...relationship })),
    outlierFieldKeys: [...(findings.outlierFieldKeys ?? [])],
  };
};

const fieldModelsFrom = (config: AnalyseNodeConfig): ExtractionFieldModel[] => {
  const models = (config.fields ?? []).flatMap((draft) => {
    const built = buildExtractionField(draft);
    return built.error
      ? []
      : [
          templateFieldToModel(built.data.field, {
            instruction: built.data.instruction,
            locked: false,
          }),
        ];
  });
  return models.length > 0 ? models : [emptyExtractionField()];
};

export const analyseFormFromConfig = (config: AnalyseNodeConfig): AnalyseForm => {
  const rules = analyseRulesOf(config);
  return {
    documentStepIds: config.documentSteps ?? [],
    contributions: analyseContributionsOf(config).map((source) => {
      const kinds = contributionKindsOf(source);
      return { slot: source.slot, uploads: kinds.includes("upload"), generated: kinds.includes("generated") };
    }),
    fields: fieldModelsFrom(config),
    rules: rules.length > 0 ? rules.map((rule) => ({ ...rule })) : [emptyRuleRow()],
    instruction: config.instruction ?? "",
    reviewThresholdPercent: String(Math.round(reviewThresholdOf(config) * 100)),
    findings: findingsFormFrom(findingsOf(config)),
  };
};

// The flow's declared slots to tick, plus any already ticked that the flow has
// since stopped declaring, so they can still be seen and removed.
export const contributionChoices = (
  declared: readonly { key: string; label: string }[],
  ticked: readonly ContributionRow[],
): { slot: string; label: string }[] => [
  ...declared.map((slot) => ({ slot: slot.key, label: slot.label })),
  ...ticked
    .filter((row) => !declared.some((slot) => slot.key === row.slot))
    .map((row) => ({ slot: row.slot, label: `${row.slot} (no longer declared)` })),
];

export const toggleContribution = (rows: readonly ContributionRow[], slot: string): ContributionRow[] =>
  rows.some((row) => row.slot === slot)
    ? rows.filter((row) => row.slot !== slot)
    : [...rows, { slot, uploads: true, generated: true }];

const contributionsConfigFrom = (
  rows: readonly ContributionRow[],
): { config?: ContributionDocumentSource[]; problems: string[] } => {
  if (rows.length === 0) return { problems: [] };
  if (rows.some((row) => !row.uploads && !row.generated)) {
    return { problems: ["Tick uploads, generated documents or both for each contribution."] };
  }
  return {
    config: rows.map((row) =>
      row.uploads && row.generated
        ? { slot: row.slot }
        : { slot: row.slot, kinds: [row.uploads ? "upload" : "generated"] },
    ),
    problems: [],
  };
};

const uniqueRuleId = (description: string, taken: Set<string>): string => {
  const base = deriveFieldKey(description);
  let candidate = base;
  for (let suffix = 2; taken.has(candidate); suffix += 1) candidate = `${base}_${suffix}`;
  return candidate;
};

const rulesFrom = (rows: AnalyseRuleRow[]): AnalyseRule[] => {
  const filled = rows.filter((row) => row.description.trim().length > 0);
  const taken = new Set(filled.filter((row) => row.id !== "").map((row) => row.id));
  return filled.map((row) => {
    const id = row.id !== "" ? row.id : uniqueRuleId(row.description.trim(), taken);
    taken.add(id);
    return { id, description: row.description.trim(), severity: row.severity };
  });
};

const thresholdFrom = (percent: string): { value?: number; problem?: string } => {
  if (percent.trim() === "") return {};
  const parsed = Number(percent);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100) {
    return { problem: "The review threshold must be a percentage from 0 to 100." };
  }
  return { value: parsed / 100 };
};

const FINDINGS_THRESHOLD_PROBLEM =
  "The findings threshold must be a percentage above 0 and up to 100.";
const FINDINGS_MINIMUM_PROBLEM =
  "Findings need a whole number of at least 2 documents to be drawn from.";

const findingsConfigFrom = (
  form: FindingsForm,
): { config?: FindingsConfig; problems: string[] } => {
  if (!form.enabled) return { problems: [] };
  const problems: string[] = [];
  const config: FindingsConfig = {};

  if (form.thresholdPercent.trim() !== "") {
    const percent = Number(form.thresholdPercent);
    if (!Number.isFinite(percent) || percent <= 0 || percent > 100)
      problems.push(FINDINGS_THRESHOLD_PROBLEM);
    else config.threshold = percent / 100;
  }
  const minimum = Number(form.minimumDocuments);
  if (form.minimumDocuments.trim() === "" || !Number.isInteger(minimum) || minimum < 2)
    problems.push(FINDINGS_MINIMUM_PROBLEM);
  else config.minimumDocuments = minimum;

  const trends = form.trends.filter((trend) => trend.fieldKey !== "" && trend.orderByKey !== "");
  const relationships = form.relationships.filter(
    (pair) => pair.firstRuleId !== "" && pair.secondRuleId !== "",
  );
  if (trends.length > 0) config.trends = trends;
  if (relationships.length > 0) config.relationships = relationships;
  if (form.outlierFieldKeys.length > 0) config.outlierFieldKeys = form.outlierFieldKeys;
  return { config, problems };
};

// What a trend, relationship or outlier row can point at: the fields the step
// extracts and the rules as they will be saved, so a row stays valid across an
// unsaved edit.
export const findingChoices = (form: AnalyseForm) => ({
  fields: form.fields
    .filter((field) => field.label.trim().length > 0)
    .flatMap((field) => {
      const built = buildExtractionField(extractionFieldToDraft(field));
      return built.error ? [] : [{ key: built.data.field.key, label: field.label.trim() }];
    }),
  rules: rulesFrom(form.rules).map((rule) => ({ id: rule.id, description: rule.description })),
});

export interface AnalyseConfigOutcome {
  config: AnalyseNodeConfig;
  problems: string[];
}

// The saved config, and what stops it being a step the engine can run. The
// domain's own check is the one that decides, so the panel cannot accept a step
// the run would later refuse.
export const analyseConfigFromForm = (form: AnalyseForm): AnalyseConfigOutcome => {
  const threshold = thresholdFrom(form.reviewThresholdPercent);
  const instruction = form.instruction.trim();
  const findings = findingsConfigFrom(form.findings);
  const contributions = contributionsConfigFrom(form.contributions);
  const config: AnalyseNodeConfig = {
    ...(form.documentStepIds.length > 0 ? { documentSteps: form.documentStepIds } : {}),
    ...(contributions.config ? { contributions: contributions.config } : {}),
    fields: form.fields
      .filter((field) => field.label.trim().length > 0)
      .map(extractionFieldToDraft),
    rules: rulesFrom(form.rules),
    ...(instruction.length > 0 ? { instruction } : {}),
    ...(threshold.value !== undefined ? { reviewThreshold: threshold.value } : {}),
    ...(findings.config ? { findings: findings.config } : {}),
  };

  const problems = [
    ...(threshold.problem ? [threshold.problem] : []),
    ...findings.problems,
    ...contributions.problems,
  ];
  const schema = analyseExtractionSchema(config);
  if (schema.error) problems.push(schema.error.message);
  return { config, problems };
};

const plural = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? "" : "s"}`;

export const analyseSubtitle = (config: AnalyseNodeConfig): string => {
  const rules = analyseRulesOf(config).length;
  if (rules === 0) return "No rules yet";
  return `${plural(rules, "rule")} · ${plural((config.fields ?? []).length, "field")}`;
};
