import {
  acceptedHandoffSourcesOfSnapshot,
  err,
  isAnotherOrganisation,
  latestContributionTo,
  ok,
  sourceAllowsCaseAnalysis,
  type AcceptedHandoffSource,
  type Flow,
  type IFlowRepository,
  type IFlowVersionRepository,
  type ISessionHandoffRepository,
  type ISessionRepository,
  type IUserRepository,
  type Result,
  type Session,
} from "@wayfinder/domain";

export interface WithholdCrossOrganisationContributionsDependencies {
  handoffs: Pick<ISessionHandoffRepository, "listByCase">;
  sessions: Pick<ISessionRepository, "findById">;
  flows: Pick<IFlowRepository, "findById">;
  users: Pick<IUserRepository, "findById">;
  flowVersions: Pick<IFlowVersionRepository, "getById">;
}

// Which contributions a case-wide analysis may not read (ADR-075 §6): those from
// a flow in another organisation that the analysing flow's acceptance does not
// allow case analysis for. The acceptance is the one the session's own version
// was published with, so a later edit does not widen a run already under way.
export class WithholdCrossOrganisationContributions {
  constructor(private readonly dependencies: WithholdCrossOrganisationContributionsDependencies) {}

  async withheldSlots(input: { sessionId: string; slots: readonly string[] }): Promise<Result<ReadonlySet<string>>> {
    const withheld = new Set<string>();
    if (input.slots.length === 0) return ok(withheld);

    const found = await this.dependencies.sessions.findById(input.sessionId);
    if (found.error) return err(found.error);
    const session = found.data;
    if (!session?.caseId) return ok(withheld);

    const rows = await this.dependencies.handoffs.listByCase(session.caseId);
    if (rows.error) return err(rows.error);
    const own = await this.analysingFlow(session);
    if (own.error) return err(own.error);
    if (!own.data) return ok(withheld);

    for (const slot of input.slots) {
      const contribution = latestContributionTo(rows.data, session.id, slot);
      if (!contribution) continue;
      const contributor = await this.dependencies.sessions.findById(contribution.fromSessionId);
      if (contributor.error) return err(contributor.error);
      if (!contributor.data) continue;

      const organisation = await this.organisationOfFlow(contributor.data.flowId);
      if (organisation.error) return err(organisation.error);
      if (!isAnotherOrganisation(own.data.organisationId, organisation.data)) continue;
      if (!sourceAllowsCaseAnalysis(own.data.accepted, contributor.data.flowId)) withheld.add(slot);
    }
    return ok(withheld);
  }

  private async analysingFlow(
    session: Session,
  ): Promise<Result<{ organisationId: string | null; accepted: AcceptedHandoffSource[] } | null>> {
    const flow = await this.dependencies.flows.findById(session.flowId);
    if (flow.error) return err(flow.error);
    if (!flow.data) return ok(null);
    const organisation = await this.organisationOfOwner(flow.data);
    if (organisation.error) return err(organisation.error);

    const version = session.flowVersionId ? await this.dependencies.flowVersions.getById(session.flowVersionId) : null;
    if (version?.error) return err(version.error);
    const accepted = version?.data
      ? acceptedHandoffSourcesOfSnapshot(version.data.snapshot)
      : (flow.data.acceptsHandoffsFrom ?? []);
    return ok({ organisationId: organisation.data, accepted });
  }

  private async organisationOfFlow(flowId: string): Promise<Result<string | null>> {
    const flow = await this.dependencies.flows.findById(flowId);
    if (flow.error) return err(flow.error);
    return flow.data ? this.organisationOfOwner(flow.data) : ok(null);
  }

  private async organisationOfOwner(flow: Flow): Promise<Result<string | null>> {
    const owner = await this.dependencies.users.findById(flow.ownerUserId);
    if (owner.error) return err(owner.error);
    return ok(owner.data?.organisationId ?? null);
  }
}
