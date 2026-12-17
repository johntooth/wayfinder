import {
  analyseExtractionSchema,
  analyseRulesOf,
  buildExtractionField,
  DEFAULT_REVIEW_THRESHOLD,
  deriveFieldKey,
  reviewThresholdOf,
  type AnalyseNodeConfig,
  type AnalyseRule,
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

export interface AnalyseForm {
  documentStepIds: string[];
  fields: ExtractionFieldModel[];
  rules: AnalyseRuleRow[];
  instruction: string;
  reviewThresholdPercent: string;
}

export const emptyRuleRow = (): AnalyseRuleRow => ({ id: "", description: "", severity: "medium" });

export const emptyAnalyseForm = (): AnalyseForm => ({
  documentStepIds: [],
  fields: [emptyExtractionField()],
  rules: [emptyRuleRow()],
  instruction: "",
  reviewThresholdPercent: String(Math.round(DEFAULT_REVIEW_THRESHOLD * 100)),
});

const fieldModelsFrom = (config: AnalyseNodeConfig): ExtractionFieldModel[] => {
  const models = (config.fields ?? []).flatMap((draft) => {
    const built = buildExtractionField(draft);
    return built.error ? [] : [templateFieldToModel(built.data.field, { instruction: built.data.instruction, locked: false })];
  });
  return models.length > 0 ? models : [emptyExtractionField()];
};

export const analyseFormFromConfig = (config: AnalyseNodeConfig): AnalyseForm => {
  const rules = analyseRulesOf(config);
  return {
    documentStepIds: config.documentSteps ?? [],
    fields: fieldModelsFrom(config),
    rules: rules.length > 0 ? rules.map((rule) => ({ ...rule })) : [emptyRuleRow()],
    instruction: config.instruction ?? "",
    reviewThresholdPercent: String(Math.round(reviewThresholdOf(config) * 100)),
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
  const config: AnalyseNodeConfig = {
    ...(form.documentStepIds.length > 0 ? { documentSteps: form.documentStepIds } : {}),
    fields: form.fields.filter((field) => field.label.trim().length > 0).map(extractionFieldToDraft),
    rules: rulesFrom(form.rules),
    ...(instruction.length > 0 ? { instruction } : {}),
    ...(threshold.value !== undefined ? { reviewThreshold: threshold.value } : {}),
  };

  const problems = threshold.problem ? [threshold.problem] : [];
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
