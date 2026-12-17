import {
  contributionSlotsOfSnapshot,
  handoffTargetsOf,
  ok,
  triggerInputsOfSnapshot,
  type FlowNodeType,
  type HandoffTargetMeta,
  type IFlowRepository,
  type IFlowVersionRepository,
  type Result,
} from "@wayfinder/domain";

export interface LoadHandoffTargetsDependencies {
  flows: Pick<IFlowRepository, "findById">;
  flowVersions: Pick<IFlowVersionRepository, "latestPublished">;
}

// What the reference checker needs to know about every flow a handoff step
// names (ADR-071 §1). Undefined when the flow has no handoff step, so a flow
// without one costs no lookups and its check is unchanged.
export const loadHandoffTargets = async (
  nodes: readonly { type: FlowNodeType; config: Record<string, unknown> }[],
  dependencies: LoadHandoffTargetsDependencies,
): Promise<Result<Record<string, HandoffTargetMeta | null> | undefined>> => {
  const flowIds = new Set(
    nodes.filter((node) => node.type === "handoff").flatMap((node) => handoffTargetsOf(node.config).map((target) => target.flowId)),
  );
  if (flowIds.size === 0) return ok(undefined);

  const targets: Record<string, HandoffTargetMeta | null> = {};
  for (const flowId of flowIds) {
    const flow = await dependencies.flows.findById(flowId);
    if (flow.error) return flow;
    const version = await dependencies.flowVersions.latestPublished(flowId);
    if (version.error) return version;
    const available = flow.data && !flow.data.deletedAt && version.data;
    targets[flowId] =
      available && version.data
        ? {
            name: flow.data!.name,
            triggerInputs: triggerInputsOfSnapshot(version.data.snapshot),
            contributionSlots: contributionSlotsOfSnapshot(version.data.snapshot),
          }
        : null;
  }
  return ok(targets);
};
