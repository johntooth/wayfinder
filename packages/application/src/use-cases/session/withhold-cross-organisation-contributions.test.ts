import { describe, expect, it } from "vitest";
import { buildFlowSnapshot, ok, type Flow, type Session, type SessionHandoff, type User } from "@wayfinder/domain";
import { WithholdCrossOrganisationContributions } from "./withhold-cross-organisation-contributions";

const flow = (id: string, ownerUserId: string, overrides: Partial<Flow> = {}): Flow =>
  ({ id, name: id, ownerUserId, acceptsHandoffsFrom: [], contributionSlots: [], triggerInputs: [], contextDocs: [], ...overrides }) as Flow;

const row = (slot: string, fromSessionId: string): SessionHandoff =>
  ({ fromSessionId, toSessionId: "endpoint", slot, status: "completed", createdAt: new Date(0) }) as SessionHandoff;

const endpoint = { id: "endpoint", caseId: "case-1", flowId: "flow-end", flowVersionId: "version-end" } as unknown as Session;

const build = (options: { endpointSession?: Session; endpointFlow: Flow; contributorFlows: Record<string, Flow>; owners: Record<string, string | null> }) => {
  const flows: Record<string, Flow> = { [options.endpointFlow.id]: options.endpointFlow, ...options.contributorFlows };
  return new WithholdCrossOrganisationContributions({
    handoffs: { listByCase: async () => ok([row("legal", "s-legal"), row("finance", "s-finance")]) },
    sessions: {
      findById: async (id: string) => {
        if (id === "endpoint") return ok(options.endpointSession ?? endpoint);
        return ok({ id, flowId: id === "s-legal" ? "flow-legal" : "flow-finance" } as never);
      },
    },
    flows: { findById: async (id: string) => ok(flows[id] ?? null) },
    users: { findById: async (id: string) => ok({ id, organisationId: options.owners[id] ?? null } as User) },
    flowVersions: {
      getById: async () =>
        ok({ snapshot: buildFlowSnapshot(options.endpointFlow, [], []) } as never),
    },
  });
};

const owners = { "owner-end": "org-1", "owner-legal": "org-2", "owner-finance": "org-1" };

describe("WithholdCrossOrganisationContributions", () => {
  it("withholds a contribution from another organisation the acceptance does not allow", async () => {
    const check = build({
      endpointFlow: flow("flow-end", "owner-end", { acceptsHandoffsFrom: ["flow-legal", "flow-finance"] }),
      contributorFlows: { "flow-legal": flow("flow-legal", "owner-legal"), "flow-finance": flow("flow-finance", "owner-finance") },
      owners,
    });

    const result = await check.withheldSlots({ sessionId: "endpoint", slots: ["legal", "finance"] });

    expect([...result.data!]).toEqual(["legal"]);
  });

  it("reads a contribution from another organisation once the acceptance allows case analysis", async () => {
    const check = build({
      endpointFlow: flow("flow-end", "owner-end", {
        acceptsHandoffsFrom: [{ flowId: "flow-legal", allowCaseAnalysis: true }, "flow-finance"],
      }),
      contributorFlows: { "flow-legal": flow("flow-legal", "owner-legal"), "flow-finance": flow("flow-finance", "owner-finance") },
      owners,
    });

    const result = await check.withheldSlots({ sessionId: "endpoint", slots: ["legal", "finance"] });

    expect(result.data?.size).toBe(0);
  });

  it("withholds nothing when the case has no cross-organisation contribution", async () => {
    const check = build({
      endpointFlow: flow("flow-end", "owner-end", { acceptsHandoffsFrom: ["flow-legal", "flow-finance"] }),
      contributorFlows: { "flow-legal": flow("flow-legal", "owner-end"), "flow-finance": flow("flow-finance", "owner-finance") },
      owners,
    });

    const result = await check.withheldSlots({ sessionId: "endpoint", slots: ["legal", "finance"] });

    expect(result.data?.size).toBe(0);
  });

  it("withholds nothing for a session with no case", async () => {
    const check = build({
      endpointSession: { ...endpoint, caseId: null } as Session,
      endpointFlow: flow("flow-end", "owner-end"),
      contributorFlows: {},
      owners,
    });

    expect((await check.withheldSlots({ sessionId: "endpoint", slots: ["legal"] })).data?.size).toBe(0);
  });
});
