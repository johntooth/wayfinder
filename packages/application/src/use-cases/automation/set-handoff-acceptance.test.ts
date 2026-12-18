import { describe, expect, it } from "vitest";
import { ok, type Flow } from "@wayfinder/domain";
import { SetHandoffAcceptance } from "./set-handoff-acceptance";

const build = () => {
  const updates: Array<{ id: string; acceptsHandoffsFrom?: unknown[] }> = [];
  const useCase = new SetHandoffAcceptance({
    update: async (id, patch) => {
      updates.push({ id, ...patch });
      return ok({ id, acceptsHandoffsFrom: patch.acceptsHandoffsFrom } as Flow);
    },
  });
  return { useCase, updates };
};

describe("SetHandoffAcceptance", () => {
  it("saves the flows whose handoffs the flow accepts, without duplicates", async () => {
    const { useCase, updates } = build();

    const result = await useCase.execute({ flowId: "flow-b", sourceFlowIds: ["flow-a", "flow-a", "flow-c"] });

    expect(result.data?.acceptsHandoffsFrom).toEqual(["flow-a", "flow-c"]);
    expect(updates).toEqual([{ id: "flow-b", acceptsHandoffsFrom: ["flow-a", "flow-c"] }]);
  });

  it("refuses a flow accepting handoffs from itself", async () => {
    const { useCase, updates } = build();

    const result = await useCase.execute({ flowId: "flow-b", sourceFlowIds: ["flow-b"] });

    expect(result.error?.code).toBe("VALIDATION_FAILED");
    expect(updates).toHaveLength(0);
  });

  it("clears the acceptance with an empty list", async () => {
    const { useCase, updates } = build();

    await useCase.execute({ flowId: "flow-b", sourceFlowIds: [] });

    expect(updates[0]!.acceptsHandoffsFrom).toEqual([]);
  });

  it("keeps analysis off for a source unless it is asked for", async () => {
    const { useCase } = build();

    const result = await useCase.execute({ flowId: "flow-b", sourceFlowIds: ["flow-a", "flow-c"], caseAnalysisFlowIds: ["flow-c"] });

    expect(result.data?.acceptsHandoffsFrom).toEqual(["flow-a", { flowId: "flow-c", allowCaseAnalysis: true }]);
  });

  it("refuses analysis for a flow it does not accept", async () => {
    const { useCase, updates } = build();

    const result = await useCase.execute({ flowId: "flow-b", sourceFlowIds: ["flow-a"], caseAnalysisFlowIds: ["flow-z"] });

    expect(result.error?.code).toBe("VALIDATION_FAILED");
    expect(updates).toHaveLength(0);
  });
});
