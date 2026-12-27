import {
  analyseOutputFields,
  analyseRulesOf,
  needsReview,
  parseVerdict,
  reviewThresholdOf,
  VERDICT_VALUES,
  type AnalyseNodeConfig,
  type ExtractionRecord,
  type StepOutputField,
} from "@wayfinder/domain";

export interface AnalyseStepOutput {
  fields: StepOutputField[];
  // Documents that have a verdict for at least one rule.
  documentsAnalysed: number;
}

const tally = (records: ExtractionRecord[], ruleId: string): string => {
  const counts = new Map<string, number>(VERDICT_VALUES.map((verdict) => [verdict, 0]));
  for (const record of records) {
    const field = record.fields.find((candidate) => candidate.key === ruleId);
    const verdict = field ? parseVerdict(field.value) : null;
    if (verdict) counts.set(verdict, (counts.get(verdict) ?? 0) + 1);
  }
  return VERDICT_VALUES.map((verdict) => `${verdict} ${counts.get(verdict)}`).join(", ");
};

// What an analyse step writes to its step output from its records as they stand:
// two counts and one tally per rule. Built from the records every time, so a
// verdict a reviewer overrides is reflected by building it again.
export const buildAnalyseStepOutput = (
  config: AnalyseNodeConfig,
  records: ExtractionRecord[],
): AnalyseStepOutput => {
  const rules = analyseRulesOf(config);
  const isVerdict = (key: string) => rules.some((rule) => rule.id === key);
  const judged = records.filter((record) => record.fields.some((field) => isVerdict(field.key)));

  const threshold = reviewThresholdOf(config);
  const reviewCount = judged
    .flatMap((record) => record.fields.filter((field) => isVerdict(field.key)))
    .filter((field) => needsReview(field, threshold)).length;

  const values: Record<string, string> = {
    documents_analysed: String(judged.length),
    needs_review: String(reviewCount),
    ...Object.fromEntries(rules.map((rule) => [rule.id, tally(judged, rule.id)])),
  };
  return {
    documentsAnalysed: judged.length,
    fields: analyseOutputFields(config).map((field) => ({
      key: field.key,
      label: field.label,
      type: field.type,
      value: values[field.key] ?? "",
    })),
  };
};
