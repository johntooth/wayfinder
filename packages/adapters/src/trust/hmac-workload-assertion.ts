import {
  domainError,
  err,
  ok,
  WORKLOAD_ASSERTION_AUDIENCE,
  MAX_WORKLOAD_ASSERTION_LIFETIME_SECONDS,
  type IClock,
  type IWorkloadAssertionVerifier,
  type Result,
  type WorkloadAssertion,
} from "@wayfinder/domain";
import { signWorkloadAssertionToken, verifyWorkloadAssertionToken } from "@wayfinder/shared";

// `secrets` is the current secret first, then the previous one while a rotation
// is in progress (ADR-081 §5).
export class HmacWorkloadAssertionVerifier implements IWorkloadAssertionVerifier {
  constructor(private readonly secrets: readonly string[]) {}

  async verify(header: string): Promise<Result<WorkloadAssertion>> {
    const claims = await verifyWorkloadAssertionToken(header, this.secrets).catch(() => undefined);
    if (!claims) {
      return err(domainError("VALIDATION_FAILED", "Workload assertion is malformed or not signed by a configured secret"));
    }
    return ok(claims);
  }
}

// For workloads that call the API without passing through the web tier, such as
// the Lambda handlers. The web tier signs with the same shared function inside
// its middleware.
export class HmacWorkloadAssertionSigner {
  constructor(
    private readonly secret: string,
    private readonly workload: string,
    private readonly clock: IClock,
  ) {}

  sign(host: string): Promise<string> {
    const issuedAt = Math.floor(this.clock.now().getTime() / 1000);
    return signWorkloadAssertionToken(this.secret, {
      workload: this.workload,
      audience: WORKLOAD_ASSERTION_AUDIENCE,
      host,
      issuedAt,
      expiresAt: issuedAt + MAX_WORKLOAD_ASSERTION_LIFETIME_SECONDS,
    });
  }
}
