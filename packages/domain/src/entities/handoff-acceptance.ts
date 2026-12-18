// One flow a target accepts handoffs from (ADR-075 §3). A plain id accepts the
// handoff and nothing more; the entry form also lets a case-wide analysis in the
// target read that flow's contribution documents, which only matters across
// organisations (ADR-075 §6). Plain ids are what flows stored before H7.
export type AcceptedHandoffSource = string | { flowId: string; allowCaseAnalysis?: boolean };

const flowIdOf = (entry: AcceptedHandoffSource): string => (typeof entry === "string" ? entry : entry.flowId);

export const acceptedSourceFlowIds = (accepted: readonly AcceptedHandoffSource[] | undefined): string[] =>
  (accepted ?? []).map(flowIdOf);

export const sourceAllowsCaseAnalysis = (
  accepted: readonly AcceptedHandoffSource[] | undefined,
  sourceFlowId: string,
): boolean =>
  (accepted ?? []).some(
    (entry) => typeof entry !== "string" && entry.flowId === sourceFlowId && entry.allowCaseAnalysis === true,
  );

// What is stored for an acceptance: a source that allows no analysis stays a
// plain id, so analysis is off unless it was asked for.
export const acceptedSourcesFrom = (
  sourceFlowIds: readonly string[],
  caseAnalysisFlowIds: readonly string[],
): AcceptedHandoffSource[] =>
  sourceFlowIds.map((flowId) =>
    caseAnalysisFlowIds.includes(flowId) ? { flowId, allowCaseAnalysis: true } : flowId,
  );

// A flow's organisation is its owner's (ADR-038). An owner with none is outside
// every organisation, so a flow of theirs is another organisation's to anyone in one.
export const isAnotherOrganisation = (first: string | null, second: string | null): boolean => first !== second;

export interface CrossOrganisationContext {
  isAdmin: boolean;
  // Holds `flow:handoff_cross_org`.
  holdsPermission: boolean;
  anotherOrganisation: boolean;
}

export type CrossOrganisationDecision = { allowed: true } | { allowed: false; reason: string };

// Who may name a flow in another organisation as a handoff target or an accepted
// source (ADR-075 §6). Both sides still have to name each other; this is only
// the author's side of that.
export const canNameAcrossOrganisations = (context: CrossOrganisationContext): CrossOrganisationDecision => {
  if (!context.anotherOrganisation || context.isAdmin || context.holdsPermission) return { allowed: true };
  return {
    allowed: false,
    reason: "You do not have permission to hand off to or accept handoffs from another organisation.",
  };
};
