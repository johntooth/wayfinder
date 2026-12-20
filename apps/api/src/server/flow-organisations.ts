import { isAnotherOrganisation, type Flow } from "@wayfinder/domain";
import type { Container } from "~api/lib/container";
import { toTrpcError } from "./trpc-errors";

// A flow belongs to its owner's organisation (ADR-038); null is unaffiliated.
// A lookup that fails throws rather than reading as "same organisation", since a
// cross-organisation check that fails open would let a handoff through.
export const organisationsOfFlows = async (
  container: Container,
  flows: ReadonlyArray<Pick<Flow, "id" | "ownerUserId">>,
): Promise<Map<string, string | null>> => {
  const organisations = new Map<string, string | null>();
  if (flows.length === 0) return organisations;
  const owners = await container.repos.users.findByIds([...new Set(flows.map((flow) => flow.ownerUserId))]);
  if (owners.error) throw toTrpcError(owners.error);
  const organisationOfOwner = new Map(owners.data.map((user) => [user.id, user.organisationId ?? null]));
  for (const flow of flows) organisations.set(flow.id, organisationOfOwner.get(flow.ownerUserId) ?? null);
  return organisations;
};

// Which of `otherFlowIds` belong to a different organisation from `flowId`.
export const flowsInAnotherOrganisation = async (
  container: Container,
  flowId: string,
  otherFlowIds: readonly string[],
): Promise<ReadonlySet<string>> => {
  const found = await Promise.all([flowId, ...otherFlowIds].map((id) => container.repos.flows.findById(id)));
  const flows: Flow[] = [];
  for (const result of found) {
    if (result.error) throw toTrpcError(result.error);
    if (result.data) flows.push(result.data);
  }
  const organisations = await organisationsOfFlows(container, flows);
  const own = organisations.get(flowId) ?? null;
  return new Set(
    otherFlowIds.filter((id) => organisations.has(id) && isAnotherOrganisation(own, organisations.get(id) ?? null)),
  );
};
