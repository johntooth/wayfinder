import {
  domainError,
  err,
  validateContributionSlots,
  type ContributionSlot,
  type Flow,
  type IFlowRepository,
  type Result,
} from "@wayfinder/domain";

const MAX_SLOTS = 20;

// Saves the contribution slots a flow declares (ADR-076 §1). Like trigger inputs
// and handoff acceptance, they reach new handoffs once the flow is next published.
export class SetContributionSlots {
  constructor(private readonly flows: Pick<IFlowRepository, "update">) {}

  async execute(input: { flowId: string; slots: ContributionSlot[] }): Promise<Result<Flow>> {
    if (input.slots.length > MAX_SLOTS) {
      return err(domainError("VALIDATION_FAILED", `A flow can declare at most ${MAX_SLOTS} contribution slots.`));
    }
    const slots = input.slots.map((slot) => ({ ...slot, sourceFlowIds: [...new Set(slot.sourceFlowIds)] }));
    const problems = validateContributionSlots(slots);
    if (slots.some((slot) => slot.sourceFlowIds.includes(input.flowId))) {
      problems.push("A slot cannot expect contributions from the flow itself.");
    }
    if (problems.length > 0) return err(domainError("VALIDATION_FAILED", problems.join(" ")));
    return this.flows.update(input.flowId, { contributionSlots: slots });
  }
}
