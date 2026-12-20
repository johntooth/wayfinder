import { signWorkloadAssertionToken } from "@wayfinder/shared";

const WORKLOAD_NAME = "web";
const AUDIENCE = "api";
// ADR-081 §2.1: short enough that a captured assertion is useless almost at once.
const LIFETIME_SECONDS = 60;

export interface MintWorkloadAssertionInput {
  readonly secret: string;
  // The browser's host, which the API resolves the org from.
  readonly host: string;
  readonly nowMs?: number;
}

// Runs in Next.js middleware (Edge runtime) as well as server components, so it
// uses Web Crypto only (ADR-079 §3).
export const mintWorkloadAssertion = ({
  secret,
  host,
  nowMs = Date.now(),
}: MintWorkloadAssertionInput): Promise<string> => {
  const issuedAt = Math.floor(nowMs / 1000);
  return signWorkloadAssertionToken(secret, {
    workload: WORKLOAD_NAME,
    audience: AUDIENCE,
    host,
    issuedAt,
    expiresAt: issuedAt + LIFETIME_SECONDS,
  });
};
