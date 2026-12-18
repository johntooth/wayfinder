import { describe, expect, it } from "vitest";
import { buildFlowSnapshot, ok, type Flow, type FlowVersion, type TriggerInput } from "@wayfinder/domain";
import { loadHandoffTargets } from "./load-handoff-targets";

const targetFlow = (id: string, triggerInputs: TriggerInput[] = []): Flow =>
  ({ id, name: `Flow ${id}`, status: "published", deletedAt: null, triggerInputs, contextDocs: [] }) as unknown as Flow;

const handoffNode = (...flowIds: string[]) => ({
  type: "handoff" as const,
  config: { targets: flowIds.map((flowId) => ({ flowId, inputMapping: {}, mode: "continue", assignee: { mode: "source_owner" } })) },
});

const dependencies = (flows: Record<string, Flow | null>, published: string[]) => ({
  flows: { findById: async (id: string) => ok(flows[id] ?? null) },
  flowVersions: {
    latestPublished: async (flowId: string) =>
      ok(
        published.includes(flowId) && flows[flowId]
          ? ({ id: `v-${flowId}`, snapshot: buildFlowSnapshot(flows[flowId]!, [], []) } as unknown as FlowVersion)
          : null,
      ),
  },
});

describe("loadHandoffTargets", () => {
  it("describes each target by its published version's name and declared inputs", async () => {
    const input: TriggerInput = { key: "amount", label: "Amount", type: "number", required: true };

    const result = await loadHandoffTargets(
      [handoffNode("b")],
      dependencies({ b: targetFlow("b", [input]) }, ["b"]),
    );

    expect(result.data).toEqual({ b: { name: "Flow b", triggerInputs: [input], contributionSlots: [] } });
  });

  it("marks a target with no published version, or a deleted flow, as unavailable", async () => {
    const deleted = { ...targetFlow("c"), deletedAt: new Date(0) } as Flow;

    const result = await loadHandoffTargets(
      [handoffNode("b", "c", "missing")],
      dependencies({ b: targetFlow("b"), c: deleted }, ["c"]),
    );

    expect(result.data).toEqual({ b: null, c: null, missing: null });
  });

  it("looks nothing up when the flow has no handoff step", async () => {
    const result = await loadHandoffTargets([{ type: "email", config: {} }], dependencies({}, []));

    expect(result.data).toBeUndefined();
  });
});
