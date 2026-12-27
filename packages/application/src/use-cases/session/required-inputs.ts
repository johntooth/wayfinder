import type { AutoNodeConfig } from "@wayfinder/domain";

// A blank required input still dispatches and comes back as a plausible answer
// about less than was asked. Refusing puts the gap in front of the operator
// instead. A field mapped to "none" is deliberately empty and never counts.
// Only where the author declares the fields: an n8n step's are read from its
// workflow, which states no optionality, so all of them arrive as required and
// refusing would block a flow its author cannot correct.
export const blankRequiredInputs = (config: AutoNodeConfig, fields: Record<string, string>): string[] => {
  if (config.executor !== "a2a" && config.executor !== "mock") return [];
  return (config.requestFields ?? [])
    .filter((field) => !field.optional && field.type !== "group")
    .filter((field) => config.requestFieldValues?.[field.key]?.kind !== "none")
    .filter((field) => (fields[field.key] ?? "").trim() === "")
    .map((field) => field.label);
};
