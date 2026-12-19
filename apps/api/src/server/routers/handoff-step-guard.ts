import { canConfigureHandoff, canNameAcrossOrganisations, handoffTargetsOf } from "@wayfinder/domain";

export interface HandoffStepGuardDependencies {
  // Ids of the published flows the caller can discover.
  discoverableFlowIds: () => Promise<ReadonlySet<string>>;
  // Which of these flows belong to a different organisation from the source flow.
  otherOrganisationFlowIds: (flowIds: string[]) => Promise<ReadonlySet<string>>;
}

export interface HandoffStepRejection {
  code: "FORBIDDEN";
  message: string;
}

// The server-side half of the handoff step editor (ADR-075 §6): the author must
// hold `flow:handoff` (or be an admin) and must be able to see each target flow,
// and a target in another organisation also needs `flow:handoff_cross_org` (§6).
// Editing the source flow is checked by the caller before this runs. Null means
// the save may go ahead.
export const handoffStepRejection = async (
  dependencies: HandoffStepGuardDependencies,
  caller: { isAdmin: boolean; holdsPermission: boolean; holdsCrossOrganisationPermission?: boolean },
  type: string | undefined,
  config: Record<string, unknown> | undefined,
): Promise<HandoffStepRejection | null> => {
  if (type !== "handoff") return null;

  const targets = handoffTargetsOf(config ?? {}).filter((target) => target.flowId);
  const discoverable = targets.length > 0 ? await dependencies.discoverableFlowIds() : new Set<string>();
  const otherOrganisation =
    targets.length > 0
      ? await dependencies.otherOrganisationFlowIds(targets.map((target) => target.flowId))
      : new Set<string>();
  const { holdsCrossOrganisationPermission = false, ...authoring } = caller;
  const decisions = [
    canConfigureHandoff({ ...authoring, canEditSource: true, canDiscoverTarget: true }),
    ...targets.flatMap((target) => [
      canConfigureHandoff({ ...authoring, canEditSource: true, canDiscoverTarget: discoverable.has(target.flowId) }),
      canNameAcrossOrganisations({
        isAdmin: caller.isAdmin,
        holdsPermission: holdsCrossOrganisationPermission,
        anotherOrganisation: otherOrganisation.has(target.flowId),
      }),
    ]),
  ];
  const refused = decisions.find((decision) => !decision.allowed);
  return refused && !refused.allowed ? { code: "FORBIDDEN", message: refused.reason } : null;
};
