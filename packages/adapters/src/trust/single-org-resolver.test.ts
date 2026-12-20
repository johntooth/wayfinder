import { describe, expect, it } from "vitest";
import { SingleOrgResolver } from "./single-org-resolver";

describe("SingleOrgResolver", () => {
  const resolver = new SingleOrgResolver({ orgId: "default", slug: "default", status: "active" });

  it("resolves every host to the one org", async () => {
    const first = await resolver.resolve("acme.example.com");
    const second = await resolver.resolve("localhost:3000");

    expect(first.data).toEqual({ orgId: "default", slug: "default", status: "active" });
    expect(second.data).toEqual(first.data);
  });
});
