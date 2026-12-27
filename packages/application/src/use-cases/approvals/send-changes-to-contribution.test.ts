import { describe, expect, it } from "vitest";
import { ok, type FlowEdge, type FlowNode, type Session, type SessionHandoff } from "@wayfinder/domain";
import { SendChangesToContribution } from "./send-changes-to-contribution";

const ENDPOINT = "endpoint";
const CONTRIBUTOR = "contributor";

const node = (id: string, type: FlowNode["type"], flowId: string): FlowNode =>
  ({ id, flowId, type, name: id, config: {} }) as unknown as FlowNode;

const handoffRow = (overrides: Partial<SessionHandoff> = {}): SessionHandoff =>
  ({
    id: "h-old",
    caseId: "case-1",
    fromSessionId: CONTRIBUTOR,
    fromNodeId: "send",
    toSessionId: ENDPOINT,
    slot: "legal",
    status: "completed",
    createdAt: new Date("2026-12-17T00:00:00.000Z"),
    ...overrides,
  }) as SessionHandoff;

const build = (options: { rows?: SessionHandoff[]; contributor?: Partial<Session> | null; endpointEntries?: string[] } = {}) => {
  const updates: Array<{ id: string; patch: Record<string, unknown> }> = [];
  const handoffUpdates: Array<{ id: string; patch: Record<string, unknown> }> = [];
  const contributor =
    options.contributor === null
      ? null
      : ({ id: CONTRIBUTOR, flowId: "flow-a", status: "complete", userId: "owner-a", ...options.contributor } as Session);
  const endpointNodes = (options.endpointEntries ?? ["intake"]).map((id) => node(id, "conversational", "flow-b"));
  const useCase = new SendChangesToContribution({
    handoffs: {
      listByCase: async () => ok(options.rows ?? [handoffRow()]),
      update: async (id: string, patch: Record<string, unknown>) => {
        handoffUpdates.push({ id, patch });
        return ok({} as SessionHandoff);
      },
    },
    sessions: { findById: async () => ok(contributor) },
    flowNodes: {
      listByFlow: async (flowId: string) =>
        ok(flowId === "flow-a" ? [node("draft", "conversational", "flow-a"), node("send", "handoff", "flow-a")] : endpointNodes),
    },
    flowEdges: {
      listByFlow: async (flowId: string) =>
        ok(flowId === "flow-b" ? ([{ fromNodeId: endpointNodes[0]!.id, toNodeId: "sign" }] as unknown as FlowEdge[]) : []),
    },
    sessionStepOutputs: {
      listBySession: async () => ok([{ nodeId: "draft", createdAt: new Date("2026-12-17T00:00:00.000Z") }] as never),
    },
  });
  const repositories = {
    sessions: {
      update: async (id: string, patch: Record<string, unknown>) => {
        updates.push({ id, patch });
        return ok({} as Session);
      },
    },
  };
  const endpoint = { id: ENDPOINT, flowId: "flow-b", caseId: "case-1" } as Session;
  const approval = { id: "approval-1", nodeId: "sign" } as never;
  return {
    send: (slot = "legal") => useCase.execute({ repositories: repositories as never, approval, session: endpoint, slot }),
    updates,
    handoffUpdates,
  };
};

describe("SendChangesToContribution", () => {
  it("reopens the contributor at its nearest editable step, returns the endpoint to its first step and supersedes the contribution", async () => {
    const { send, updates, handoffUpdates } = build();

    const result = await send();

    expect(result.data).toMatchObject({ sent: true, caseId: "case-1", contributorSessionId: CONTRIBUTOR, endpointNodeId: "intake" });
    expect(updates).toEqual([
      { id: CONTRIBUTOR, patch: expect.objectContaining({ status: "active", currentNodeId: "draft" }) },
      { id: ENDPOINT, patch: expect.objectContaining({ currentNodeId: "intake" }) },
    ]);
    expect(handoffUpdates).toEqual([{ id: "h-old", patch: { status: "superseded" } }]);
  });

  it("sends back the newest active contribution to the slot, not an earlier superseded one", async () => {
    const { send, handoffUpdates } = build({
      rows: [
        handoffRow({ id: "h-first", status: "superseded" }),
        handoffRow({ id: "h-second", createdAt: new Date("2026-12-18T00:00:00.000Z") }),
        handoffRow({ id: "h-other", slot: "finance" }),
      ],
    });

    await send();

    expect(handoffUpdates.map((entry) => entry.id)).toEqual(["h-second"]);
  });

  it("explains why nothing moved when the slot holds no contribution", async () => {
    const { send, updates, handoffUpdates } = build({ rows: [] });

    const result = await send();

    expect(result.data).toEqual({ sent: false, reason: expect.stringContaining("legal") });
    expect(updates).toEqual([]);
    expect(handoffUpdates).toEqual([]);
  });

  it("explains why nothing moved when the contributing session was cancelled", async () => {
    const { send, updates } = build({ contributor: { status: "cancelled" } });

    expect((await send()).data).toMatchObject({ sent: false });
    expect(updates).toEqual([]);
  });

  it("explains why nothing moved when this flow has no single first step to return to", async () => {
    const { send } = build({ endpointEntries: ["intake", "other"] });

    expect((await send()).data).toMatchObject({ sent: false });
  });
});
