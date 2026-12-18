import { contributionFieldKey } from "@wayfinder/domain";
import type {
  FieldValueSource,
  FlowContextDoc,
  ILanguageModel,
  IValueSetProvider,
  Result,
  SessionStepOutput,
  TemplateField,
  UnresolvedReference,
} from "@wayfinder/domain";
import { extractStructuredFields } from "../use-cases/document/structured-fields";

export interface ResolveFieldValuesInput {
  fields: TemplateField[];
  // Keyed by TemplateField.key. A missing entry defaults to `ai`.
  valueSources: Record<string, FieldValueSource>;
  priorStepOutputs: SessionStepOutput[];
  insights: { key: string; value: string }[];
  transcript: string;
  contextDocs: FlowContextDoc[];
  instruction: string;
  purpose: string;
  userId?: string | null;
  flowId?: string | null;
  sessionId?: string | null;
  // Supplies the valid set for fields bound to a lookup source, so a small set
  // reaches the extraction prompt (ADR-050 §4). Optional — omitted, external
  // fields simply stay uninlined.
  valueSetProvider?: IValueSetProvider;
  // What the watch or webhook that started the session supplied (ADR-064 §2).
  // Absent for a session a person started.
  triggerInputs?: Record<string, unknown>;
  // Told of each reference that found nothing (ADR-071 §3). The value still
  // resolves to an empty string, so a running step behaves as it did before.
  onUnresolvedReference?: (reference: UnresolvedReference) => void;
}

const findStepField = (
  outputs: SessionStepOutput[],
  nodeId: string,
  fieldKey: string,
): string | undefined => {
  const latest = outputs
    .filter((output) => output.nodeId === nodeId)
    .reduce<SessionStepOutput | null>(
      (acc, output) => (!acc || output.createdAt > acc.createdAt ? output : acc),
      null,
    );
  return latest?.fields.find((field) => field.key === fieldKey)?.value;
};

// A contribution is recorded among the joining step's output fields under a
// key that names its slot, so it is found by that key whichever step wrote it.
const findContributionField = (
  outputs: SessionStepOutput[],
  slot: string,
  fieldKey: string,
): string | undefined => {
  const key = contributionFieldKey(slot, fieldKey);
  const newestFirst = [...outputs].sort((first, second) => second.createdAt.getTime() - first.createdAt.getTime());
  for (const output of newestFirst) {
    const found = output.fields.find((candidate) => candidate.key === key);
    if (found) return found.value;
  }
  return undefined;
};

export const lookupContributionField = (
  outputs: SessionStepOutput[],
  slot: string,
  fieldKey: string,
): string => findContributionField(outputs, slot, fieldKey) ?? "";

export const lookupStepField = (
  outputs: SessionStepOutput[],
  nodeId: string,
  fieldKey: string,
): string => findStepField(outputs, nodeId, fieldKey) ?? "";

const triggerInputText = (value: unknown): string => {
  if (value === undefined || value === null) return "";
  return typeof value === "string" ? value : JSON.stringify(value);
};

// Resolves every request field to a string. `literal` and `step_field` sources
// are resolved directly; only `ai` fields are sent to the model, with earlier
// step outputs and insights provided as higher-priority context than the
// transcript.
export const resolveFieldValues = async (
  languageModel: ILanguageModel,
  input: ResolveFieldValuesInput,
): Promise<Result<Record<string, string>>> => {
  const resolved: Record<string, string> = {};
  const aiFields: TemplateField[] = [];

  for (const field of input.fields) {
    const source = input.valueSources[field.key] ?? { kind: "ai" };
    if (source.kind === "none") {
      continue;
    }
    if (source.kind === "literal") {
      resolved[field.key] = source.value;
      continue;
    }
    if (source.kind === "trigger_input") {
      const supplied = input.triggerInputs?.[source.inputKey];
      // A hand-started session has no trigger inputs at all and blanks by
      // design (ADR-064 §2); only a trigger that omitted a key is a miss.
      if (input.triggerInputs && (supplied === undefined || supplied === null)) {
        input.onUnresolvedReference?.({
          location: field.key,
          source: "trigger_input",
          detail: `The trigger did not supply "${source.inputKey}".`,
        });
      }
      resolved[field.key] = triggerInputText(supplied);
      continue;
    }
    if (source.kind === "contribution") {
      const value = findContributionField(input.priorStepOutputs, source.slot, source.fieldKey);
      if (value === undefined) {
        input.onUnresolvedReference?.({
          location: field.key,
          source: "contribution",
          detail: `No "${source.fieldKey}" has been recorded for the slot "${source.slot}".`,
        });
      }
      resolved[field.key] = value ?? "";
      continue;
    }
    if (source.kind === "step_field") {
      const value = findStepField(input.priorStepOutputs, source.nodeId, source.fieldKey);
      if (value === undefined) {
        input.onUnresolvedReference?.({
          location: field.key,
          source: "step_field",
          referencedNodeId: source.nodeId,
          detail: `No "${source.fieldKey}" was recorded by the step ${source.nodeId}.`,
        });
      }
      resolved[field.key] = value ?? "";
      continue;
    }
    aiFields.push(field);
  }

  if (aiFields.length === 0) return { data: resolved };

  const extracted = await extractStructuredFields(languageModel, {
    fields: aiFields,
    transcript: input.transcript,
    contextDocs: input.contextDocs,
    instruction: input.instruction,
    purpose: input.purpose,
    userId: input.userId,
    flowId: input.flowId,
    sessionId: input.sessionId,
    priorStepOutputs: input.priorStepOutputs,
    insights: input.insights,
    valueSetProvider: input.valueSetProvider,
  });
  if (extracted.error) return extracted;

  for (const field of aiFields) {
    // This resolver serves scalar request fields (literal/step_field/ai). Group
    // arrays are out of scope here (deferred external-classification path) — a
    // non-string value coerces to blank rather than leaking an array.
    const value = extracted.data[field.key];
    resolved[field.key] = typeof value === "string" ? value : "";
  }

  return { data: resolved };
};
