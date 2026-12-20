import { describe, expect, it } from "vitest";
import type { Container } from "~api/lib/container";
import { flowsInAnotherOrganisation, organisationsOfFlows } from "./flow-organisations";

const containerOf = (owners: Record<string, string | null>, flows: Record<string, string>) =>
  ({
    repos: {
      flows: { findById: async (id: string) => ({ data: flows[id] ? { id, ownerUserId: flows[id] } : null }) },
      users: {
        findByIds: async (ids: string[]) => ({ data: ids.map((id) => ({ id, organisationId: owners[id] ?? null })) }),
      },
    },
  }) as unknown as Container;

describe("organisationsOfFlows", () => {
  it("reads each flow's organisation from its owner", async () => {
    const container = containerOf({ "owner-a": "org-1", "owner-b": null }, {});

    const result = await organisationsOfFlows(container, [
      { id: "flow-a", ownerUserId: "owner-a" },
      { id: "flow-b", ownerUserId: "owner-b" },
    ]);

    expect([...result]).toEqual([
      ["flow-a", "org-1"],
      ["flow-b", null],
    ]);
  });
});

describe("flowsInAnotherOrganisation", () => {
  const container = containerOf(
    { "owner-a": "org-1", "owner-b": "org-1", "owner-c": "org-2", "owner-d": null },
    { "flow-a": "owner-a", "flow-b": "owner-b", "flow-c": "owner-c", "flow-d": "owner-d" },
  );

  it("names the flows owned in a different organisation, including an unaffiliated owner's", async () => {
    const result = await flowsInAnotherOrganisation(container, "flow-a", ["flow-b", "flow-c", "flow-d"]);

    expect([...result].sort()).toEqual(["flow-c", "flow-d"]);
  });

  it("does not name a flow it cannot find", async () => {
    const result = await flowsInAnotherOrganisation(container, "flow-a", ["flow-missing"]);

    expect(result.size).toBe(0);
  });
});
