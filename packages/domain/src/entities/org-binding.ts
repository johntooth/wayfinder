export type OrgStatus = "active" | "suspended";

// The organisation a request is for. In single-org mode every host resolves to
// the one binding built from the environment; in a shared fleet it comes from
// the org registry (ADR-080).
export interface OrgBinding {
  readonly orgId: string;
  readonly slug: string;
  readonly status: OrgStatus;
}
