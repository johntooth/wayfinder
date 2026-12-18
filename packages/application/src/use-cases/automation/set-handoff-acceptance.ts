import { acceptedSourcesFrom, domainError, err, type Flow, type IFlowRepository, type Result } from "@wayfinder/domain";

const MAX_ACCEPTED_SOURCES = 100;

// Saves which flows may start this one with a handoff (ADR-075 §3). Like trigger
// inputs, it takes effect for new handoffs once the flow is next published.
export class SetHandoffAcceptance {
  constructor(private readonly flows: Pick<IFlowRepository, "update">) {}

  async execute(input: {
    flowId: string;
    sourceFlowIds: string[];
    caseAnalysisFlowIds?: string[];
  }): Promise<Result<Flow>> {
    const sourceFlowIds = [...new Set(input.sourceFlowIds)];
    if (sourceFlowIds.includes(input.flowId)) {
      return err(domainError("VALIDATION_FAILED", "A flow cannot accept handoffs from itself."));
    }
    if (sourceFlowIds.length > MAX_ACCEPTED_SOURCES) {
      return err(domainError("VALIDATION_FAILED", `A flow can accept handoffs from at most ${MAX_ACCEPTED_SOURCES} flows.`));
    }
    const caseAnalysisFlowIds = input.caseAnalysisFlowIds ?? [];
    if (caseAnalysisFlowIds.some((flowId) => !sourceFlowIds.includes(flowId))) {
      return err(domainError("VALIDATION_FAILED", "Case analysis can only be allowed for a flow this one accepts handoffs from."));
    }
    return this.flows.update(input.flowId, { acceptsHandoffsFrom: acceptedSourcesFrom(sourceFlowIds, caseAnalysisFlowIds) });
  }
}
