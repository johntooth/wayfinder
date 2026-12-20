// The only audience an assertion may carry: the API. An assertion minted for
// anything else is denied, so a token captured elsewhere cannot be replayed here.
export const WORKLOAD_ASSERTION_AUDIENCE = "api";

// ADR-081 §2.1. Short enough that a captured assertion is useless almost at once.
export const MAX_WORKLOAD_ASSERTION_LIFETIME_SECONDS = 60;

// How far ahead of the API's clock an assertion may be issued. The same 60 s that
// ADR-081 tolerates the other way, where a slow clock makes assertions arrive
// expired; without it a token dated ahead would outlive its lifetime.
export const MAX_WORKLOAD_ASSERTION_CLOCK_SKEW_SECONDS = 60;

// Verified claims of a short-lived service assertion (ADR-081). Times are Unix
// epoch seconds. `host` is the org host the caller is acting for.
export interface WorkloadAssertion {
  readonly workload: string;
  readonly audience: string;
  readonly host: string;
  readonly issuedAt: number;
  readonly expiresAt: number;
}
