import { canConfigureHandoff, handoffTargetsOf } from "@wayfinder/domain";

export interface HandoffStepGuardDependencies {
  // Ids of the published flows the caller can discover.
  discoverableFlowIds: () => Promise<ReadonlySet<string>>;
}

export interface HandoffStepRejection {
  code: "FORBIDDEN";
  message: string;
}

// The server-side half of the handoff step editor (ADR-075 §6): the author must
// hold `flow:handoff` (or be an admin) and must be able to see each target flow.
// Editing the source flow is checked by the caller before this runs. Null means
// the save may go ahead.
export const handoffStepRejection = async (
  dependencies: HandoffStepGuardDependencies,
  caller: { isAdmin: boolean; holdsPermission: boolean },
  type: string | undefined,
  config: Record<string, unknown> | undefined,
): Promise<HandoffStepRejection | null> => {
  if (type !== "handoff") return null;

  const targets = handoffTargetsOf(config ?? {}).filter((target) => target.flowId);
  const discoverable = targets.length > 0 ? await dependencies.discoverableFlowIds() : new Set<string>();
  const decisions = [
    canConfigureHandoff({ ...caller, canEditSource: true, canDiscoverTarget: true }),
    ...targets.map((target) =>
      canConfigureHandoff({ ...caller, canEditSource: true, canDiscoverTarget: discoverable.has(target.flowId) }),
    ),
  ];
  const refused = decisions.find((decision) => !decision.allowed);
  return refused && !refused.allowed ? { code: "FORBIDDEN", message: refused.reason } : null;
};
