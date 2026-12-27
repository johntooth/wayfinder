// A flow's acceptance as the editor holds it (ADR-075 §3): the flows it accepts
// handoffs from, and of those, the ones whose contributions a case-wide analysis
// here may read. The second list only matters across organisations (§6).
export interface AcceptanceChoice {
  sourceFlowIds: string[];
  caseAnalysisFlowIds: string[];
}

export const toggleAcceptedSource = (choice: AcceptanceChoice, flowId: string): AcceptanceChoice => {
  if (choice.sourceFlowIds.includes(flowId)) {
    return {
      sourceFlowIds: choice.sourceFlowIds.filter((candidate) => candidate !== flowId),
      caseAnalysisFlowIds: choice.caseAnalysisFlowIds.filter((candidate) => candidate !== flowId),
    };
  }
  return { ...choice, sourceFlowIds: [...choice.sourceFlowIds, flowId] };
};

export const toggleCaseAnalysis = (choice: AcceptanceChoice, flowId: string): AcceptanceChoice => {
  if (!choice.sourceFlowIds.includes(flowId)) return choice;
  return {
    ...choice,
    caseAnalysisFlowIds: choice.caseAnalysisFlowIds.includes(flowId)
      ? choice.caseAnalysisFlowIds.filter((candidate) => candidate !== flowId)
      : [...choice.caseAnalysisFlowIds, flowId],
  };
};

export const acceptanceCandidateLabel = (candidate: { name: string; otherOrganisation: boolean }): string =>
  candidate.otherOrganisation ? `${candidate.name} (another organisation)` : candidate.name;
