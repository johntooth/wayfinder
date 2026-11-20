import type { ExtractionField, ExtractionRecord } from "@wayfinder/domain";

// Models miscount when they tally a long digest themselves (a total that is off
// by a few, or a count that disagrees with the names listed after it). The
// narrative is given these counts, computed here, and told to use them rather than count.

// A multiple-choice answer is stored as text ("North, South"); it is split on the
// separators models use for a list.
const answerParts = (value: string, multiple: boolean): string[] =>
  (multiple ? value.split(/,|;|\band\b|\n/) : [value]).map((part) => part.trim().toLowerCase()).filter(Boolean);

const optionCounts = (field: ExtractionField, records: ExtractionRecord[]): string[] => {
  const options = field.field.options ?? [];
  const multiple = field.field.multiple === true;
  const namesByOption = new Map(options.map((option) => [option, [] as string[]]));
  const other: string[] = [];
  for (const record of records) {
    const value = record.fields.find((candidate) => candidate.key === field.field.key)?.value ?? "";
    const parts = answerParts(value, multiple);
    const matched = options.filter((option) => parts.includes(option.toLowerCase()));
    for (const option of matched) namesByOption.get(option)!.push(record.label);
    if (parts.length > 0 && matched.length === 0) other.push(record.label);
  }
  const lines = options.map((option) => {
    const names = namesByOption.get(option)!;
    return `  - ${option}: ${names.length}${names.length > 0 ? ` (${names.join("; ")})` : ""}`;
  });
  if (other.length > 0) lines.push(`  - another answer: ${other.length} (${other.join("; ")})`);
  return lines;
};

export const runFacts = (fields: ExtractionField[], records: ExtractionRecord[]): string => {
  const lines = [`Records: ${records.length}`];
  for (const field of fields) {
    const filled = records.filter((record) =>
      (record.fields.find((candidate) => candidate.key === field.field.key)?.value ?? "").trim().length > 0,
    ).length;
    lines.push(`${field.field.label}: given by ${filled} of ${records.length}`);
    if ((field.field.options?.length ?? 0) > 0) lines.push(...optionCounts(field, records));
  }
  return lines.join("\n");
};
