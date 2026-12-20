import { describe, expect, it } from "vitest";
import { isErr, isOk, type IClock } from "@wayfinder/domain";
import { HmacWorkloadAssertionSigner, HmacWorkloadAssertionVerifier } from "./hmac-workload-assertion";

const clockAt = (epochSeconds: number): IClock => ({ now: () => new Date(epochSeconds * 1000) });

describe("HmacWorkloadAssertionSigner", () => {
  it("mints a 60 second assertion for the api audience bound to the host", async () => {
    const signer = new HmacWorkloadAssertionSigner("secret", "worker", clockAt(2_000));
    const verifier = new HmacWorkloadAssertionVerifier(["secret"]);

    const token = await signer.sign("acme.example.com");
    const result = await verifier.verify(token);

    expect(result.data).toEqual({
      workload: "worker",
      audience: "api",
      host: "acme.example.com",
      issuedAt: 2_000,
      expiresAt: 2_060,
    });
  });
});

describe("HmacWorkloadAssertionVerifier", () => {
  const signWith = (secret: string) =>
    new HmacWorkloadAssertionSigner(secret, "web", clockAt(2_000)).sign("acme.example.com");

  it("returns an error for an undecodable header rather than throwing", async () => {
    const verifier = new HmacWorkloadAssertionVerifier(["secret"]);

    const result = await verifier.verify("A.A");

    expect(isErr(result)).toBe(true);
  });

  it("accepts an assertion signed with the previous secret during rotation", async () => {
    const verifier = new HmacWorkloadAssertionVerifier(["new-secret", "old-secret"]);

    const result = await verifier.verify(await signWith("old-secret"));

    expect(isOk(result)).toBe(true);
  });

  it("refuses an assertion signed with an unknown secret", async () => {
    const verifier = new HmacWorkloadAssertionVerifier(["new-secret"]);

    const result = await verifier.verify(await signWith("attacker-secret"));

    expect(isErr(result)).toBe(true);
    expect(result.error?.code).toBe("VALIDATION_FAILED");
  });

  it("refuses a malformed header", async () => {
    const verifier = new HmacWorkloadAssertionVerifier(["secret"]);

    const result = await verifier.verify("garbage");

    expect(result.error?.code).toBe("VALIDATION_FAILED");
  });
});
