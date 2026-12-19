// The only audience an assertion may carry: the API. An assertion minted for
// anything else is denied, so a token captured elsewhere cannot be replayed here.
export const WORKLOAD_ASSERTION_AUDIENCE = "api";

// ADR-081 §2.1. Short enough that a captured assertion is useless almost at once.
export const MAX_WORKLOAD_ASSERTION_LIFETIME_SECONDS = 60;

// Verified claims of a short-lived service assertion (ADR-081). Times are Unix
// epoch seconds. `host` is the org host the caller is acting for.
export interface WorkloadAssertion {
  readonly workload: string;
  readonly audience: string;
  readonly host: string;
  readonly issuedAt: number;
  readonly expiresAt: number;
}
