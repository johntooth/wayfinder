import { describe, expect, it } from "vitest";
import {
  signWorkloadAssertionToken,
  verifyWorkloadAssertionToken,
  type WorkloadAssertionClaims,
} from "./workload-assertion-token";

const claims: WorkloadAssertionClaims = {
  workload: "web",
  audience: "api",
  host: "acme.example.com",
  issuedAt: 1_000,
  expiresAt: 1_060,
};

describe("workload assertion token", () => {
  it("round-trips the claims under the same secret", async () => {
    const token = await signWorkloadAssertionToken("current-secret", claims);

    expect(await verifyWorkloadAssertionToken(token, ["current-secret"])).toEqual(claims);
  });

  it("accepts a token signed with the previous secret while it is still configured", async () => {
    const token = await signWorkloadAssertionToken("old-secret", claims);

    expect(await verifyWorkloadAssertionToken(token, ["new-secret", "old-secret"])).toEqual(claims);
  });

  it("rejects a token once its secret is no longer configured", async () => {
    const token = await signWorkloadAssertionToken("old-secret", claims);

    expect(await verifyWorkloadAssertionToken(token, ["new-secret"])).toBeUndefined();
  });

  it("rejects a token whose claims were altered after signing", async () => {
    const token = await signWorkloadAssertionToken("secret", claims);
    const [, signature] = token.split(".");
    const forgedClaims = btoa(JSON.stringify({ ...claims, host: "victim.example.com" }))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");

    expect(await verifyWorkloadAssertionToken(`${forgedClaims}.${signature}`, ["secret"])).toBeUndefined();
  });

  it("rejects malformed input without throwing", async () => {
    expect(await verifyWorkloadAssertionToken("not-a-token", ["secret"])).toBeUndefined();
    expect(await verifyWorkloadAssertionToken("a.b.c", ["secret"])).toBeUndefined();
    expect(await verifyWorkloadAssertionToken("", ["secret"])).toBeUndefined();
  });

  // A base64url segment one character past a multiple of four cannot be decoded,
  // and `atob` throws on it rather than returning nothing.
  it("rejects a segment whose length no base64 encoding produces, without throwing", async () => {
    await expect(verifyWorkloadAssertionToken("A.A", ["secret"])).resolves.toBeUndefined();
    await expect(verifyWorkloadAssertionToken("eyJ9.AAAAA", ["secret"])).resolves.toBeUndefined();
  });

  it("rejects everything when no secret is configured", async () => {
    const token = await signWorkloadAssertionToken("secret", claims);

    expect(await verifyWorkloadAssertionToken(token, [])).toBeUndefined();
  });

  it("rejects a correctly signed payload that is not an assertion", async () => {
    const token = await signWorkloadAssertionToken("secret", { nonsense: true } as never);

    expect(await verifyWorkloadAssertionToken(token, ["secret"])).toBeUndefined();
  });
});
