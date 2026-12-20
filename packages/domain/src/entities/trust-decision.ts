import type { OrgBinding } from "./org-binding";
import {
  MAX_WORKLOAD_ASSERTION_CLOCK_SKEW_SECONDS,
  MAX_WORKLOAD_ASSERTION_LIFETIME_SECONDS,
  WORKLOAD_ASSERTION_AUDIENCE,
  type WorkloadAssertion,
} from "./workload-assertion";

// "session" routes need all three checks of ADR-081 §2. "public" routes skip the
// user check only. "webhook" routes are called by a third party that cannot mint
// an assertion, so their own HMAC signature replaces the workload check (§2.4).
export type RouteTrustKind = "session" | "public" | "webhook";

export type AssertionEvidence =
  | { readonly kind: "absent" }
  // Present but unreadable, or signed with no configured secret.
  | { readonly kind: "rejected" }
  | { readonly kind: "verified"; readonly assertion: WorkloadAssertion };

export type OrgEvidence =
  | { readonly kind: "resolved"; readonly binding: OrgBinding }
  | { readonly kind: "unresolved" };

export type WebhookSignatureEvidence = "valid" | "invalid" | "absent";

export interface TrustInput {
  readonly routeKind: RouteTrustKind;
  readonly nowSeconds: number;
  // The host the caller says it is acting for, carried beside the assertion. The
  // standard `Host` and `X-Forwarded-Host` headers are never passed here.
  readonly requestedHost: string | undefined;
  readonly assertion: AssertionEvidence;
  readonly org: OrgEvidence;
  // Whether a session was validated in the resolved org's own database.
  readonly hasSession: boolean;
  readonly webhookSignature: WebhookSignatureEvidence;
}

export type TrustDenialReason =
  | "ASSERTION_MISSING"
  | "ASSERTION_INVALID"
  | "ASSERTION_EXPIRED"
  | "ASSERTION_NOT_YET_VALID"
  | "ASSERTION_LIFETIME_EXCESSIVE"
  | "ASSERTION_AUDIENCE_MISMATCH"
  | "ASSERTION_HOST_MISMATCH"
  | "ORG_UNKNOWN"
  | "ORG_SUSPENDED"
  | "SESSION_REQUIRED"
  | "WEBHOOK_SIGNATURE_INVALID";

// Carries the org whenever one resolved, so a denial is audited in that org's own
// log rather than the platform's (ADR-081 §4).
export type TrustDecision =
  | { readonly allowed: true; readonly org: OrgBinding; readonly workload: string | undefined }
  | {
      readonly allowed: false;
      readonly reason: TrustDenialReason;
      readonly org: OrgBinding | undefined;
      readonly workload: string | undefined;
    };

const assertionDenial = (
  assertion: WorkloadAssertion,
  input: TrustInput,
): TrustDenialReason | undefined => {
  if (assertion.expiresAt <= input.nowSeconds) return "ASSERTION_EXPIRED";
  if (assertion.issuedAt - input.nowSeconds > MAX_WORKLOAD_ASSERTION_CLOCK_SKEW_SECONDS) {
    return "ASSERTION_NOT_YET_VALID";
  }
  if (assertion.expiresAt - assertion.issuedAt > MAX_WORKLOAD_ASSERTION_LIFETIME_SECONDS) {
    return "ASSERTION_LIFETIME_EXCESSIVE";
  }
  if (assertion.audience !== WORKLOAD_ASSERTION_AUDIENCE) return "ASSERTION_AUDIENCE_MISMATCH";
  if (assertion.host !== input.requestedHost) return "ASSERTION_HOST_MISMATCH";
  return undefined;
};

const orgDenial = (org: OrgEvidence): TrustDenialReason | undefined => {
  if (org.kind === "unresolved") return "ORG_UNKNOWN";
  if (org.binding.status === "suspended") return "ORG_SUSPENDED";
  return undefined;
};

export const decideTrust = (input: TrustInput): TrustDecision => {
  const org = input.org.kind === "resolved" ? input.org.binding : undefined;
  const workload = input.assertion.kind === "verified" ? input.assertion.assertion.workload : undefined;
  const deny = (reason: TrustDenialReason): TrustDecision => ({
    allowed: false,
    reason,
    org,
    workload,
  });

  if (input.routeKind === "webhook") {
    const unusableOrg = orgDenial(input.org);
    if (unusableOrg) return deny(unusableOrg);
    if (input.webhookSignature !== "valid") return deny("WEBHOOK_SIGNATURE_INVALID");
    return { allowed: true, org: org as OrgBinding, workload: undefined };
  }

  if (input.assertion.kind === "absent") return deny("ASSERTION_MISSING");
  if (input.assertion.kind === "rejected") return deny("ASSERTION_INVALID");

  const badAssertion = assertionDenial(input.assertion.assertion, input);
  if (badAssertion) return deny(badAssertion);

  const unusableOrg = orgDenial(input.org);
  if (unusableOrg) return deny(unusableOrg);

  if (input.routeKind === "session" && !input.hasSession) return deny("SESSION_REQUIRED");

  return { allowed: true, org: org as OrgBinding, workload };
};
