import type { ContributionSlot } from "./contribution-slot";
import type { AcceptedHandoffSource } from "./handoff-acceptance";
import type { TriggerInput } from "./flow-trigger";
export type FlowStatus = "draft" | "published";
export type FlowPermissionRole = "owner" | "viewer";

// Discriminates the two flow paradigms (ADR-033). Guided code paths never read
// this — it defaults to "guided" so every existing flow is untouched. An
// extraction flow carries an extraction schema instead of a node graph.
export type FlowType = "guided" | "extraction";
export type ExtractionStatus = "pending" | "complete" | "failed" | "unsupported";

export type FlowVisibility =
  | { kind: "private" }
  | { kind: "global" }
  | { kind: "group"; groupIds: string[] }
  // Visible to users in the flow owner's organisation (ADR-038). The owner's
  // organisation is resolved at listing time from `owner_user_id`, so this
  // variant carries no id of its own — it always means "the owner's organisation".
  | { kind: "organisation" };

export type FlowVisibilityKind = FlowVisibility["kind"];

export interface FlowPermission {
  userId: string;
  role: FlowPermissionRole;
}

export interface FlowContextDoc {
  id: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  storagePath: string;
  extractedText: string | null;
  extractionStatus: ExtractionStatus;
  // SHA-256 of `extractedText`, stamped into a version's snapshot when it is
  // published (ADR-077 §4). Never set on the live flow row.
  sha256?: string | null;
}

export interface Flow {
  id: string;
  name: string;
  description: string | null;
  icon: string | null;
  expertRole: string | null;
  ownerUserId: string;
  flowType: FlowType;
  status: FlowStatus;
  visibility: FlowVisibility;
  permissions: FlowPermission[];
  contextDocs: FlowContextDoc[];
  // Inputs a watch or webhook supplies when it starts the flow (ADR-064 §1).
  // Optional so fixtures from before triggers satisfy the type; absent is none.
  triggerInputs?: TriggerInput[];
  // Ids of the flows whose handoff steps may start this flow (ADR-075 §3).
  // Absent or empty accepts none; copied into each published snapshot.
  acceptsHandoffsFrom?: AcceptedHandoffSource[];
  // Where other flows' work lands when this flow is the end of a join (ADR-076 §1).
  // Absent or empty declares none; copied into each published snapshot.
  contributionSlots?: ContributionSlot[];
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

// Who may edit a flow — and therefore who may test-run an unpublished draft of
// it (ADR-048 §3). Stated once, in the domain, because the same rule is now
// enforced in two places: the router before a mutation, and StartSession before
// it bypasses the published-only guard. A test run of a draft must never become
// a way for an operator to reach unpublished work.
export const canUserEditFlow = (
  flow: Pick<Flow, "ownerUserId" | "permissions">,
  userId: string,
  isAdmin: boolean,
): boolean => {
  if (isAdmin) return true;
  if (flow.ownerUserId === userId) return true;
  return flow.permissions.some(
    (permission) => permission.userId === userId && permission.role === "owner",
  );
};

export interface NewFlow {
  name: string;
  description?: string | null;
  icon?: string | null;
  expertRole?: string | null;
  ownerUserId: string;
  // Defaults to "guided" at the persistence layer when omitted (ADR-033 §1).
  flowType?: FlowType;
}
