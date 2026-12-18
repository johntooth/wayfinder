import { groupIdsForMemberships, isFlowDiscoverableBy, type Flow } from "@wayfinder/domain";
import type { Container } from "@/lib/container";
import { toTrpcError } from "./trpc-errors";

// Maps each of the given user ids to their organisation id (or omits them when
// unaffiliated), in a single batch lookup. Backs the `organisation` visibility
// owner-join (ADR-038) without a per-flow query or a denormalised column.
const resolveOwnerOrganisations = async (
  container: Container,
  ownerUserIds: string[],
  viewerUserId: string,
): Promise<Map<string, string | null>> => {
  const uniqueIds = [...new Set([...ownerUserIds, viewerUserId])];
  const map = new Map<string, string | null>();
  if (uniqueIds.length === 0) return map;
  const usersResult = await container.repos.users.findByIds(uniqueIds);
  if (usersResult.error) return map;
  for (const user of usersResult.data) {
    map.set(user.id, user.organisationId);
  }
  return map;
};

export interface FlowViewer {
  container: Container;
  userId: string;
  isAdmin: boolean;
}

// The flows, out of those given, that their visibility opens to the viewer.
export const filterDiscoverableFlows = async (viewer: FlowViewer, flows: Flow[]): Promise<Flow[]> => {
  const { container, userId, isAdmin } = viewer;
  // Resolve the viewer's groups per request so a group-visible flow appears the
  // moment they join and disappears the moment they are removed (ADR-036).
  const groupContext = await container.useCases.resolveGroupAuthorization.execute(userId, isAdmin);
  const viewerGroupIds = groupContext.error ? [] : groupIdsForMemberships(groupContext.data.memberships);

  // Resolve the viewer's and each owner's organisation (the owner-join,
  // ADR-038) so an organisation-visible flow is discoverable exactly to users
  // who share its owner's organisation. Batched into one user lookup.
  const organisationByUserId = await resolveOwnerOrganisations(
    container,
    flows.map((flow) => flow.ownerUserId),
    userId,
  );
  const viewerOrganisationId = organisationByUserId.get(userId) ?? null;

  return flows.filter((flow) =>
    isFlowDiscoverableBy(flow.visibility, {
      ownerUserId: flow.ownerUserId,
      viewerUserId: userId,
      viewerGroupIds,
      ownerOrganisationId: organisationByUserId.get(flow.ownerUserId) ?? null,
      viewerOrganisationId,
      viewerIsAdmin: isAdmin,
    }),
  );
};

// The published flows the caller can see (ADR-036, ADR-038): what New Chat
// lists, and what a handoff step may name as a target.
export const discoverablePublishedFlows = async (viewer: FlowViewer): Promise<Flow[]> => {
  const result = await viewer.container.useCases.listFlows.execute();
  if (result.error) throw toTrpcError(result.error);
  return filterDiscoverableFlows(
    viewer,
    result.data.filter((flow) => flow.status === "published"),
  );
};
