import { describe, expect, it } from "vitest";
import { verifyWorkloadAssertionToken } from "@wayfinder/shared";
import { mintWorkloadAssertion } from "./workload-assertion";

describe("mintWorkloadAssertion", () => {
  const secret = "w".repeat(32);

  it("signs a 60 second assertion for the api audience, bound to the host", async () => {
    const token = await mintWorkloadAssertion({ secret, host: "acme.example.com", nowMs: 5_000_000 });

    expect(await verifyWorkloadAssertionToken(token, [secret])).toEqual({
      workload: "web",
      audience: "api",
      host: "acme.example.com",
      issuedAt: 5_000,
      expiresAt: 5_060,
    });
  });

  it("mints a different assertion for each second, so a captured one cannot be reused later", async () => {
    const first = await mintWorkloadAssertion({ secret, host: "acme.example.com", nowMs: 5_000_000 });
    const second = await mintWorkloadAssertion({ secret, host: "acme.example.com", nowMs: 6_000_000 });

    expect(first).not.toBe(second);
  });
});
