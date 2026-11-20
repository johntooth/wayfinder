import type { StepOutputField, TemplateField, ToolRecordCitation } from "@wayfinder/domain";

// Automated (auto) and MCP steps report their outcome as one system line; these
// prefixes are the ones the auto-step dispatch, agent-step-result.ts and
// ExecuteQueuedMcpCalls write.
const COMPLETED_PREFIXES = ["Completed agent step:", "Completed tool step:", "Completed automated step:"];
const FAILED_PREFIXES = ["This agent step (", "This tool step (", "This automated step ("];

export type StepOutcome = "completed" | "failed";

export const stepOutcomeOf = (content: string): StepOutcome | null => {
  if (COMPLETED_PREFIXES.some((prefix) => content.startsWith(prefix))) return "completed";
  if (FAILED_PREFIXES.some((prefix) => content.startsWith(prefix))) return "failed";
  return null;
};

export const isResultStepType = (nodeType: string | null | undefined): boolean =>
  nodeType === "auto" || nodeType === "mcp";

export interface StepResultField {
  key: string;
  label: string;
  value: string;
  citations?: ToolRecordCitation[];
}

export interface StepResultView {
  outcome: StepOutcome;
  request: StepResultField[];
  response: StepResultField[];
}

export interface BuildStepResultInput {
  content: string;
  messageCreatedAt: Date;
  stepRequest: Record<string, unknown> | undefined;
  requestFields: TemplateField[];
  // The session's outputs for this step, any order.
  outputs: { fields: StepOutputField[]; createdAt: Date }[];
}

const asText = (value: unknown): string => {
  if (value === undefined || value === null) return "";
  return typeof value === "string" ? value : JSON.stringify(value, null, 2);
};

// The result is applied before its message is posted, so the output belonging
// to a message is the newest one recorded at or before it. A failed step
// records no output, and must not borrow an earlier run's.
const outputFor = (input: BuildStepResultInput): StepOutputField[] => {
  const earlier = input.outputs.filter((output) => output.createdAt <= input.messageCreatedAt);
  const newest = earlier.reduce<(typeof earlier)[number] | null>(
    (best, output) => (!best || output.createdAt > best.createdAt ? output : best),
    null,
  );
  return newest?.fields ?? [];
};

export const buildStepResult = (input: BuildStepResultInput): StepResultView | null => {
  const outcome = stepOutcomeOf(input.content);
  if (!outcome) return null;

  const labels = new Map(input.requestFields.map((field) => [field.key, field.label]));
  const request = Object.entries(input.stepRequest ?? {}).map(([key, value]) => ({
    key,
    label: labels.get(key) ?? key,
    value: asText(value),
  }));
  const response =
    outcome === "completed"
      ? outputFor(input)
          .filter((field) => field.type !== "group")
          .map((field) => ({
            key: field.key,
            label: field.label,
            value: field.value,
            ...(field.citations && field.citations.length > 0 ? { citations: field.citations } : {}),
          }))
      : [];
  return { outcome, request, response };
};
