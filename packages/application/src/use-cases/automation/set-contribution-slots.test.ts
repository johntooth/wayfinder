import { describe, expect, it } from "vitest";
import { ok, type ContributionSlot, type Flow } from "@wayfinder/domain";
import { SetContributionSlots } from "./set-contribution-slots";

const slot = (overrides: Partial<ContributionSlot> = {}): ContributionSlot => ({
  key: "finance",
  label: "Finance",
  sourceFlowIds: [],
  fields: [],
  required: true,
  ...overrides,
});

const build = () => {
  const updates: Array<{ id: string; contributionSlots?: ContributionSlot[] }> = [];
  const useCase = new SetContributionSlots({
    update: async (id, patch) => {
      updates.push({ id, ...patch });
      return ok({ id, contributionSlots: patch.contributionSlots } as Flow);
    },
  });
  return { useCase, updates };
};

describe("SetContributionSlots", () => {
  it("saves the slots a flow declares", async () => {
    const { useCase, updates } = build();

    const result = await useCase.execute({ flowId: "flow-b", slots: [slot(), slot({ key: "legal", label: "Legal" })] });

    expect(result.data?.contributionSlots?.map((entry) => entry.key)).toEqual(["finance", "legal"]);
    expect(updates).toHaveLength(1);
  });

  it("refuses slots that are not well formed, saving nothing", async () => {
    const { useCase, updates } = build();

    const result = await useCase.execute({ flowId: "flow-b", slots: [slot(), slot()] });

    expect(result.error?.code).toBe("VALIDATION_FAILED");
    expect(result.error?.message).toContain('repeats the key "finance"');
    expect(updates).toEqual([]);
  });

  it("refuses a slot that expects contributions from the flow itself", async () => {
    const { useCase } = build();

    const result = await useCase.execute({ flowId: "flow-b", slots: [slot({ sourceFlowIds: ["flow-b"] })] });

    expect(result.error?.message).toContain("itself");
  });

  it("keeps each slot's sources free of duplicates, and clears the slots with an empty list", async () => {
    const { useCase, updates } = build();

    await useCase.execute({ flowId: "flow-b", slots: [slot({ sourceFlowIds: ["a", "a", "c"] })] });
    await useCase.execute({ flowId: "flow-b", slots: [] });

    expect(updates[0]!.contributionSlots![0]!.sourceFlowIds).toEqual(["a", "c"]);
    expect(updates[1]!.contributionSlots).toEqual([]);
  });

  it("refuses an unreasonable number of slots", async () => {
    const { useCase } = build();
    const many = Array.from({ length: 21 }, (_, index) => slot({ key: `s${index}`, label: `S${index}` }));

    expect((await useCase.execute({ flowId: "flow-b", slots: many })).error?.code).toBe("VALIDATION_FAILED");
  });
});
