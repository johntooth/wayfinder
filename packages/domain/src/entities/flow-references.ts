import type { ContributionSlot } from "./contribution-slot";
import {
  analyseContributionsOf,
  analyseDocumentStepsOf,
  analyseOutputFields,
  type AnalyseNodeConfig,
} from "./analyse-node";
import { APPROVAL_PROJECTION_FIELDS } from "./approval-record";
import type { FieldValueSource } from "./field-value-source";
import { reachableNodeIds, type FlowGraphEdge } from "./flow-graph";
import type { FlowNodeType } from "./flow-node";
import { handoffTargetsOf } from "./handoff-node";
import type { TriggerInput } from "./flow-trigger";
import type { TemplateField } from "./template-field";

// Stable codes a reference check reports (ADR-071 §1). `target_slot_unknown`
// joins this union in the thread that introduces contribution slots.
export type ReferenceIssueCode =
  | "input_missing"
  | "input_out_of_order"
  | "input_unreachable"
  | "target_input_missing"
  | "target_slot_unknown"
  | "contribution_slot_unknown";

export interface ReferenceIssue {
  code: ReferenceIssueCode;
  nodeId: string;
  nodeName: string;
  // The request field, input or schedule slot on the reading step that holds the
  // reference — the key an author would look for in the step's editor.
  location: string;
  message: string;
}

// A reference that found nothing while a step ran. The value still resolved to
// an empty string so in-flight behaviour is unchanged; this is the record that
// it did (ADR-071 §3).
export interface UnresolvedReference {
  // The request field or input on the reading step that held the reference.
  location: string;
  source: "step_field" | "trigger_input" | "contribution";
  // The step the reference named; absent for a trigger input.
  referencedNodeId?: string;
  detail: string;
}

export interface ReferenceCheckNode {
  id: string;
  name: string;
  type: FlowNodeType;
  config: Record<string, unknown>;
}

// What a handoff step needs to know about a target flow's published version.
export interface HandoffTargetMeta {
  name: string;
  triggerInputs: readonly TriggerInput[];
  // Absent reads as none declared.
  contributionSlots?: readonly ContributionSlot[];
}

export interface ReferenceCheckMeta {
  triggerInputs: readonly TriggerInput[];
  // Keyed by target flow id; null means the flow has no published version.
  // Absent means the caller did not look the targets up, so they are not checked.
  handoffTargets?: Readonly<Record<string, HandoffTargetMeta | null>>;
  // The slots this flow declares, which a `contribution` value and an analyse
  // step's contributions read. Absent means the caller did not supply them, so
  // those reads are not checked.
  contributionSlots?: readonly ContributionSlot[];
}

interface NamedSource {
  location: string;
  source: FieldValueSource;
}

const asFields = (value: unknown): TemplateField[] => (Array.isArray(value) ? value : []);

// What `RunEmailNode` writes to an email step's output once the message is sent.
const EMAIL_OUTPUT_KEYS = ["recipients", "subject", "message"];

const sourcesOfMap = (value: unknown): NamedSource[] => {
  if (typeof value !== "object" || value === null) return [];
  return Object.entries(value as Record<string, FieldValueSource>).map(([location, source]) => ({
    location,
    source,
  }));
};

const sourcesOfSlot = (location: string, value: unknown): NamedSource[] =>
  typeof value === "object" && value !== null
    ? [{ location, source: value as FieldValueSource }]
    : [];

// Every value source a step reads. Mirrors how each runner resolves its config:
// auto and MCP steps read `requestFieldValues`, an AI task `inputFieldValues`,
// and a scheduled step its anchor and spec sources.
const valueSourcesOf = (
  node: ReferenceCheckNode,
  handoffTargets: ReferenceCheckMeta["handoffTargets"],
): NamedSource[] => {
  if (node.type === "handoff") {
    return handoffTargetsOf(node.config).flatMap((target) => {
      const prefix = handoffTargets?.[target.flowId]?.name ?? target.flowId;
      return Object.entries(target.inputMapping ?? {}).map(([inputKey, source]) => ({
        location: `${prefix}.${inputKey}`,
        source,
      }));
    });
  }
  if (node.type === "auto" || node.type === "mcp") {
    return sourcesOfMap(node.config.requestFieldValues);
  }
  if (node.type === "ai_task") return sourcesOfMap(node.config.inputFieldValues);
  if (node.type === "scheduled") {
    return [
      ...sourcesOfSlot("anchor", node.config.anchorSource),
      ...sourcesOfSlot("spec", node.config.specSource),
    ];
  }
  return [];
};

// The slots an analyse step reads contributions from (ADR-076).
const contributionSlotsOf = (node: ReferenceCheckNode): string[] =>
  node.type === "analyse" ? analyseContributionsOf(node.config as AnalyseNodeConfig).map((source) => source.slot) : [];

// The earlier steps an analyse step reads uploads from (ADR-071 §1 applied to
// the document set, which is a reference like any other).
const documentStepsOf = (node: ReferenceCheckNode): string[] =>
  node.type === "analyse" ? analyseDocumentStepsOf(node.config as AnalyseNodeConfig) : [];

// The field keys a step writes to its step output, which is what a later
// `step_field` reference reads back.
const producedFieldKeys = (node: ReferenceCheckNode): Set<string> => {
  if (node.type === "auto" || node.type === "mcp") {
    return new Set(asFields(node.config.responseFields).map((field) => field.key));
  }
  if (node.type === "ai_task") {
    return new Set(asFields(node.config.structuredFields).map((field) => field.key));
  }
  if (node.type === "analyse") {
    return new Set(analyseOutputFields(node.config as AnalyseNodeConfig).map((field) => field.key));
  }
  // The raw template set, not `nodeFieldSet`: that one hides signature and
  // approval-comment slots from the conversation, but the step output still
  // records them and the editor offers them as values to read.
  if (node.type === "conversational") {
    if (node.config.outputType === "generate_document") {
      return new Set(asFields(node.config.documentTemplateFields).map((field) => field.key));
    }
    if (node.config.outputType === "structured") {
      return new Set(asFields(node.config.structuredFields).map((field) => field.key));
    }
    return new Set();
  }
  if (node.type === "approval") return new Set(APPROVAL_PROJECTION_FIELDS.map((field) => field.key));
  if (node.type === "email") return new Set(EMAIL_OUTPUT_KEYS);
  return new Set();
};

// The required inputs of each target that the step's mapping leaves unbound
// (ADR-071 §1, ADR-075 §3). A target with no published version cannot be
// started, so it is reported too. Exported so the handoff step re-checks its
// own mapping against the target as it is now, just before starting it.
export const checkHandoffTargets = (
  node: ReferenceCheckNode,
  handoffTargets: ReferenceCheckMeta["handoffTargets"],
): ReferenceIssue[] => {
  if (!handoffTargets) return [];
  const issues: ReferenceIssue[] = [];
  const report = (code: ReferenceIssueCode, location: string, message: string) => {
    issues.push({ code, nodeId: node.id, nodeName: node.name, location, message });
  };
  for (const target of handoffTargetsOf(node.config)) {
    const meta = handoffTargets[target.flowId];
    if (!meta) {
      report("input_missing", target.flowId, "hands off to a flow that is not published");
      continue;
    }
    if (target.slot && !(meta.contributionSlots ?? []).some((slot) => slot.key === target.slot)) {
      report(
        "target_slot_unknown",
        `${meta.name}.${target.slot}`,
        `hands off to ${meta.name} for a contribution slot "${target.slot}" it does not declare`,
      );
    }
    for (const input of meta.triggerInputs) {
      const source = target.inputMapping?.[input.key];
      if (!input.required || (source && source.kind !== "none")) continue;
      report(
        "target_input_missing",
        `${meta.name}.${input.key}`,
        `hands off to ${meta.name} without its required input "${input.key}"`,
      );
    }
  }
  return issues;
};

const reverseEdges = (edges: FlowGraphEdge[]): FlowGraphEdge[] =>
  edges.map((edge) => ({ fromNodeId: edge.toNodeId, toNodeId: edge.fromNodeId }));

// Checks that every `step_field` and `trigger_input` reference in a flow can
// resolve when the flow runs: the node exists, precedes the reader and produces
// the field, and a trigger input is one the flow declares. Pure, so the same
// answer comes from publish, session start and a running session's load.
export const checkFlowReferences = (
  edges: FlowGraphEdge[],
  nodes: readonly ReferenceCheckNode[],
  meta: ReferenceCheckMeta,
): ReferenceIssue[] => {
  const nodesById = new Map(nodes.map((node) => [node.id, node]));
  const declaredTriggerKeys = new Set(meta.triggerInputs.map((input) => input.key));
  const reversed = reverseEdges(edges);
  const issues: ReferenceIssue[] = [];

  for (const reader of nodes) {
    const sources = valueSourcesOf(reader, meta.handoffTargets);
    const documentSteps = documentStepsOf(reader);
    const contributionSlotsRead = contributionSlotsOf(reader);
    if (
      sources.length === 0 &&
      documentSteps.length === 0 &&
      contributionSlotsRead.length === 0 &&
      reader.type !== "handoff"
    ) {
      continue;
    }

    const upstream = reachableNodeIds(reversed, reader.id);
    const downstream = reachableNodeIds(edges, reader.id);

    const report = (code: ReferenceIssueCode, location: string, message: string) => {
      issues.push({ code, nodeId: reader.id, nodeName: reader.name, location, message });
    };

    if (reader.type === "handoff") issues.push(...checkHandoffTargets(reader, meta.handoffTargets));

    if (meta.contributionSlots) {
      const declared = meta.contributionSlots;
      for (const slotKey of contributionSlotsRead) {
        if (declared.some((slot) => slot.key === slotKey)) continue;
        report(
          "contribution_slot_unknown",
          `contributions.${slotKey}`,
          `analyses the "${slotKey}" contribution, which this flow does not declare`,
        );
      }
    }

    for (const stepId of documentSteps) {
      const referenced = nodesById.get(stepId);
      if (!referenced) {
        report("input_missing", "documents", `analyses uploads from a step that is not in this flow`);
        continue;
      }
      if (upstream.has(referenced.id)) continue;
      if (referenced.id === reader.id || downstream.has(referenced.id)) {
        report("input_out_of_order", "documents", `analyses uploads from ${referenced.name}, which runs after it`);
        continue;
      }
      report(
        "input_unreachable",
        "documents",
        `analyses uploads from ${referenced.name}, which is on a branch that never leads to it`,
      );
    }

    for (const { location, source } of sources) {
      if (source.kind === "trigger_input") {
        if (!declaredTriggerKeys.has(source.inputKey)) {
          report(
            "input_missing",
            location,
            `reads trigger input "${source.inputKey}", which this flow does not declare`,
          );
        }
        continue;
      }
      if (source.kind === "contribution") {
        const slot = meta.contributionSlots?.find((candidate) => candidate.key === source.slot);
        if (meta.contributionSlots && !slot?.fields.some((field) => field.key === source.fieldKey)) {
          report(
            "contribution_slot_unknown",
            location,
            `reads "${source.fieldKey}" of the "${source.slot}" contribution, which this flow does not declare`,
          );
        }
        continue;
      }
      if (source.kind !== "step_field") continue;

      const referenced = nodesById.get(source.nodeId);
      if (!referenced) {
        report("input_missing", location, `reads a step that is not in this flow`);
        continue;
      }
      if (!producedFieldKeys(referenced).has(source.fieldKey)) {
        report(
          "input_missing",
          location,
          `reads "${source.fieldKey}" from ${referenced.name}, which does not produce it`,
        );
        continue;
      }
      if (upstream.has(referenced.id)) continue;

      if (referenced.id === reader.id || downstream.has(referenced.id)) {
        report("input_out_of_order", location, `reads ${referenced.name}, which runs after it`);
        continue;
      }
      report(
        "input_unreachable",
        location,
        `reads ${referenced.name}, which is on a branch that never leads to it`,
      );
    }
  }

  return issues;
};

// One line per issue, led by the step it belongs to, for a refusal an author
// reads in a single pass.
export const describeReferenceIssues = (issues: readonly ReferenceIssue[]): string[] =>
  issues.map((issue) => `${issue.nodeName} (${issue.location}) ${issue.message} [${issue.code}]`);
