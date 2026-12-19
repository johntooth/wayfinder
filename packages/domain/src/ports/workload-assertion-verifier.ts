import type { Result } from "../result";
import type { WorkloadAssertion } from "../entities/workload-assertion";

// Proves a caller is a Wayfinder workload (ADR-081 §2.1). Checks the signature
// only: expiry, audience and host are judged by `decideTrust`, so every reason a
// request is denied lives in one pure, testable place.
export interface IWorkloadAssertionVerifier {
  // VALIDATION_FAILED when the header is malformed or its signature matches no
  // configured secret.
  verify(header: string): Promise<Result<WorkloadAssertion>>;
}
