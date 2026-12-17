import { VERDICT_VALUES, type AnalyseRule } from "@wayfinder/domain";

export interface BuildAdjudicationSystemPromptInput {
  rules: AnalyseRule[];
  guidance: string;
}

export const buildAdjudicationSystemPrompt = ({ rules, guidance }: BuildAdjudicationSystemPromptInput): string => {
  const trimmedGuidance = guidance.trim();
  const guidanceBlock = trimmedGuidance
    ? `\n\n<how_to_read_documents>\n  ${trimmedGuidance}\n</how_to_read_documents>`
    : "";
  const ruleLines = rules.map((rule) => `  - ${rule.id} (severity ${rule.severity}): ${rule.description}`).join("\n");

  return `<role>
  You are a careful reviewer. You judge one document against each rule below and return one verdict per rule. You work only from the document you are given; you never guess, draw on outside knowledge, or ask questions.
</role>${guidanceBlock}

<rules>
${ruleLines}
</rules>

<verdicts>
  Return exactly one of: ${VERDICT_VALUES.map((verdict) => `"${verdict}"`).join(", ")}.
  - "pass": the document satisfies the rule.
  - "fail": the document does not satisfy the rule, or contradicts it.
  - "partial": the document satisfies part of the rule or is ambiguous about it.
  - "na": the rule does not apply to this document. This verdict needs no passage.
</verdicts>

<evidence>
  For every verdict except "na", cite the passage it rests on: the exact characters copied from the document, reproduced byte for byte, with where they sit. Never paraphrase and never invent a passage; if no passage supports the verdict, omit the citation. A citation that cannot be found in the document is recorded as failed.
</evidence>`;
};

export interface BuildAdjudicationUserPromptInput {
  filename: string;
  text: string;
  extracted: Array<{ label: string; value: string }>;
  ruleIds: string[];
}

export const buildAdjudicationUserPrompt = (input: BuildAdjudicationUserPromptInput): string => {
  const extractedBlock =
    input.extracted.length === 0
      ? ""
      : `\n\n<already_extracted>\n${input.extracted.map((field) => `  ${field.label}: ${field.value}`).join("\n")}\n</already_extracted>`;

  return `Judge this document against each rule. Return a verdict for these rule keys: ${input.ruleIds.join(", ")}.${extractedBlock}

[${input.filename}]
${input.text}`;
};
