import { parseVerdict, type AnalyseRule, type FindingsConfig } from "./analyse-node";
import type { ExtractionFieldResult, ExtractionRecord } from "./extraction-record";
import type { FindingCandidate } from "./finding";
import type { FieldSourceRef } from "./field-provenance";

export const DEFAULT_FINDING_THRESHOLD = 0.5;
export const DEFAULT_MINIMUM_DOCUMENTS = 3;
export const MAX_FINDINGS_PER_RUN = 20;

// Two quoted passages are the same wording when this share of their words match.
const NEAR_DUPLICATE_SIMILARITY = 0.8;
// A modified z-score (Iglewicz and Hoaglin) beyond this is an outlier.
const OUTLIER_SCORE = 3.5;
// Where more than this share of a field's values are identical, a value that
// differs is the odd one out whatever the spread (which is then zero).
const OUTLIER_IDENTICAL_SHARE = 0.8;
const MAX_SHARED_VALUE_LENGTH = 80;

const fieldOf = (record: ExtractionRecord, key: string): ExtractionFieldResult | undefined =>
  record.fields.find((candidate) => candidate.key === key);

const valueOf = (record: ExtractionRecord, key: string): string =>
  (fieldOf(record, key)?.value ?? "").trim();

const percent = (part: number, whole: number): number => Math.round((part / whole) * 100);

const referencesOf = (fields: (ExtractionFieldResult | undefined)[]): FieldSourceRef[] =>
  fields.flatMap((field) => (field?.sourceRef ? [field.sourceRef] : []));

const numberOf = (value: string): number | null => {
  const cleaned = value.replace(/[\s,$€£%]/g, "");
  if (cleaned.length === 0) return null;
  const parsed = Number(cleaned);
  return Number.isFinite(parsed) ? parsed : null;
};

// A number, or failing that a date, as one sortable figure.
const orderOf = (value: string): number | null => {
  const numeric = numberOf(value);
  if (numeric !== null) return numeric;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : parsed;
};

const median = (values: number[]): number => {
  const sorted = [...values].sort((first, second) => first - second);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1]! + sorted[middle]!) / 2 : sorted[middle]!;
};

const round = (value: number, places = 1): number =>
  Math.round(value * 10 ** places) / 10 ** places;

interface Settings {
  threshold: number;
  minimumDocuments: number;
}

// A rule's verdict on a record, when it applied to it.
const appliedVerdict = (record: ExtractionRecord, ruleId: string) => {
  const field = fieldOf(record, ruleId);
  const verdict = field ? parseVerdict(field.value) : null;
  return verdict === null || verdict === "na" ? null : { field, verdict };
};

const ruleFailurePatterns = (
  records: ExtractionRecord[],
  rules: AnalyseRule[],
  settings: Settings,
): FindingCandidate[] =>
  rules.flatMap((rule): FindingCandidate[] => {
    const applied = records.flatMap((record) => {
      const outcome = appliedVerdict(record, rule.id);
      return outcome ? [{ record, ...outcome }] : [];
    });
    const failing = applied.filter((entry) => entry.verdict === "fail");
    if (applied.length < settings.minimumDocuments || failing.length < 2) return [];
    if (failing.length / applied.length < settings.threshold) return [];
    return [
      {
        kind: "pattern",
        recordIds: failing.map((entry) => entry.record.id),
        evidence: referencesOf(failing.map((entry) => entry.field)),
        computedBasis: {
          measure: "rule_failures",
          ruleId: rule.id,
          ruleDescription: rule.description,
          failing: failing.length,
          applicable: applied.length,
          sharePercent: percent(failing.length, applied.length),
          thresholdPercent: percent(settings.threshold, 1),
        },
      },
    ];
  });

const sharedValuePatterns = (
  records: ExtractionRecord[],
  ruleIds: Set<string>,
  settings: Settings,
): FindingCandidate[] => {
  const keys = [
    ...new Set(records.flatMap((record) => record.fields.map((field) => field.key))),
  ].filter((key) => !ruleIds.has(key));
  return keys.flatMap((key): FindingCandidate[] => {
    const given = records.filter((record) => valueOf(record, key).length > 0);
    if (given.length < settings.minimumDocuments) return [];

    const groups = new Map<string, { shown: string; records: ExtractionRecord[] }>();
    for (const record of given) {
      const value = valueOf(record, key);
      const group = groups.get(value.toLowerCase()) ?? { shown: value, records: [] };
      group.records.push(record);
      groups.set(value.toLowerCase(), group);
    }
    const largest = [...groups.values()].sort(
      (first, second) => second.records.length - first.records.length,
    )[0]!;
    if (largest.records.length < 2 || largest.shown.length > MAX_SHARED_VALUE_LENGTH) return [];
    if (largest.records.length / given.length < settings.threshold) return [];

    return [
      {
        kind: "pattern",
        recordIds: largest.records.map((record) => record.id),
        evidence: referencesOf(largest.records.map((record) => fieldOf(record, key))),
        computedBasis: {
          measure: "shared_value",
          fieldKey: key,
          value: largest.shown,
          count: largest.records.length,
          applicable: given.length,
          sharePercent: percent(largest.records.length, given.length),
          thresholdPercent: percent(settings.threshold, 1),
        },
      },
    ];
  });
};

const wordsOf = (quote: string): Set<string> =>
  new Set(quote.toLowerCase().match(/[a-z0-9]+/g) ?? []);

const similarity = (first: Set<string>, second: Set<string>): number => {
  const shared = [...first].filter((word) => second.has(word)).length;
  const total = new Set([...first, ...second]).size;
  return total === 0 ? 0 : shared / total;
};

// Greedy, in record order, against the first passage of each cluster: nothing
// random, so the same records always cluster the same way.
const recurringWordingPatterns = (
  records: ExtractionRecord[],
  rules: AnalyseRule[],
  settings: Settings,
): FindingCandidate[] =>
  rules.flatMap((rule): FindingCandidate[] => {
    const quoted = records.flatMap((record) => {
      const field = fieldOf(record, rule.id);
      const quote = field?.sourceRef?.quote;
      return field && quote ? [{ record, field, words: wordsOf(quote) }] : [];
    });
    if (quoted.length < settings.minimumDocuments) return [];

    const clusters: (typeof quoted)[] = [];
    for (const entry of quoted) {
      const cluster = clusters.find(
        (members) => similarity(members[0]!.words, entry.words) >= NEAR_DUPLICATE_SIMILARITY,
      );
      if (cluster) cluster.push(entry);
      else clusters.push([entry]);
    }

    return clusters
      .filter(
        (members) => members.length >= 2 && members.length / quoted.length >= settings.threshold,
      )
      .map(
        (members): FindingCandidate => ({
          kind: "pattern",
          recordIds: members.map((entry) => entry.record.id),
          evidence: referencesOf(members.map((entry) => entry.field)),
          computedBasis: {
            measure: "recurring_wording",
            ruleId: rule.id,
            ruleDescription: rule.description,
            count: members.length,
            applicable: quoted.length,
            sharePercent: percent(members.length, quoted.length),
            thresholdPercent: percent(settings.threshold, 1),
          },
        }),
      );
  });

const trends = (
  records: ExtractionRecord[],
  config: FindingsConfig,
  settings: Settings,
): FindingCandidate[] =>
  (config.trends ?? []).flatMap(({ fieldKey, orderByKey }): FindingCandidate[] => {
    const points = records
      .flatMap((record) => {
        const value = numberOf(valueOf(record, fieldKey));
        const order = orderOf(valueOf(record, orderByKey));
        return value === null || order === null ? [] : [{ record, value, order }];
      })
      .sort((first, second) => first.order - second.order);
    if (points.length < settings.minimumDocuments) return [];

    const steps = points.slice(1).map((point, index) => point.value - points[index]!.value);
    const rising = steps.every((step) => step >= 0) && steps.some((step) => step > 0);
    const falling = steps.every((step) => step <= 0) && steps.some((step) => step < 0);
    if (!rising && !falling) return [];

    return [
      {
        kind: "trend",
        recordIds: points.map((point) => point.record.id),
        evidence: referencesOf(points.map((point) => fieldOf(point.record, fieldKey))),
        computedBasis: {
          measure: "monotone_trend",
          fieldKey,
          orderByKey,
          direction: rising ? "increasing" : "decreasing",
          first: points[0]!.value,
          last: points[points.length - 1]!.value,
          documents: points.length,
        },
      },
    ];
  });

const relationships = (
  records: ExtractionRecord[],
  rules: AnalyseRule[],
  config: FindingsConfig,
  settings: Settings,
): FindingCandidate[] =>
  (config.relationships ?? []).flatMap(({ firstRuleId, secondRuleId }): FindingCandidate[] => {
    const first = rules.find((rule) => rule.id === firstRuleId);
    const second = rules.find((rule) => rule.id === secondRuleId);
    if (!first || !second) return [];

    const applied = records.flatMap((record) => {
      const one = appliedVerdict(record, firstRuleId);
      const other = appliedVerdict(record, secondRuleId);
      return one && other ? [{ record, one, other }] : [];
    });
    const firstFailing = applied.filter((entry) => entry.one.verdict === "fail");
    const both = firstFailing.filter((entry) => entry.other.verdict === "fail");
    const withoutFirst = applied.length - firstFailing.length;
    const secondWithoutFirst = applied.filter(
      (entry) => entry.one.verdict !== "fail" && entry.other.verdict === "fail",
    ).length;

    if (applied.length < settings.minimumDocuments || firstFailing.length < 2) return [];
    if (both.length / firstFailing.length < settings.threshold) return [];
    // If the second rule fails as readily without the first, one does not go with the other.
    if (withoutFirst > 0 && secondWithoutFirst / withoutFirst >= settings.threshold) return [];

    return [
      {
        kind: "relationship",
        recordIds: both.map((entry) => entry.record.id),
        evidence: referencesOf(both.flatMap((entry) => [entry.one.field, entry.other.field])),
        computedBasis: {
          measure: "co_failure",
          firstRuleId,
          firstRuleDescription: first.description,
          secondRuleId,
          secondRuleDescription: second.description,
          firstFailing: firstFailing.length,
          bothFailing: both.length,
          secondFailingWithoutFirst: secondWithoutFirst,
          documents: applied.length,
        },
      },
    ];
  });

const outliers = (
  records: ExtractionRecord[],
  config: FindingsConfig,
  settings: Settings,
): FindingCandidate[] =>
  (config.outlierFieldKeys ?? []).flatMap((fieldKey): FindingCandidate[] => {
    const points = records.flatMap((record) => {
      const value = numberOf(valueOf(record, fieldKey));
      return value === null ? [] : [{ record, value }];
    });
    if (points.length < settings.minimumDocuments) return [];

    const centre = median(points.map((point) => point.value));
    const spread = median(points.map((point) => Math.abs(point.value - centre)));
    const identicalShare = points.filter((point) => point.value === centre).length / points.length;

    return points.flatMap((point): FindingCandidate[] => {
      const score = spread === 0 ? null : (0.6745 * Math.abs(point.value - centre)) / spread;
      const isOutlier =
        score === null
          ? identicalShare >= OUTLIER_IDENTICAL_SHARE && point.value !== centre
          : score > OUTLIER_SCORE;
      if (!isOutlier) return [];
      return [
        {
          kind: "outlier",
          recordIds: [point.record.id],
          evidence: referencesOf([fieldOf(point.record, fieldKey)]),
          computedBasis: {
            measure: "modified_z_score",
            fieldKey,
            value: point.value,
            median: centre,
            ...(score === null ? {} : { deviationScore: round(score) }),
            documents: points.length,
          },
        },
      ];
    });
  });

// Candidates for what holds across a set of documents (ADR-074 §2). Pure and
// ordered, so a run's findings are the same every time for the same records and
// config; the model is only asked to word them afterwards.
export const detectFindings = (
  records: ExtractionRecord[],
  rules: AnalyseRule[],
  config: FindingsConfig,
): FindingCandidate[] => {
  const settings: Settings = {
    threshold: config.threshold ?? DEFAULT_FINDING_THRESHOLD,
    minimumDocuments: config.minimumDocuments ?? DEFAULT_MINIMUM_DOCUMENTS,
  };
  const ruleIds = new Set(rules.map((rule) => rule.id));

  return [
    ...ruleFailurePatterns(records, rules, settings),
    ...sharedValuePatterns(records, ruleIds, settings),
    ...recurringWordingPatterns(records, rules, settings),
    ...trends(records, config, settings),
    ...relationships(records, rules, config, settings),
    ...outliers(records, config, settings),
  ].slice(0, MAX_FINDINGS_PER_RUN);
};
