import { describe, expect, it } from "vitest";
import { approvalConfigFromValues, approvalValuesFromConfig } from "./approval-config-mapping";
import { earlierApprovalSteps } from "./approval-node-config";
import { DEFAULT_VALUES } from "./node-config-values";

describe("separation of duties in the approval config", () => {
  it("stores nothing for a node whose rules were never touched, so it behaves as before", () => {
    expect(approvalConfigFromValues(DEFAULT_VALUES)).not.toHaveProperty("separationOfDuties");
  });

  it("stores only the rules that are switched on", () => {
    const config = approvalConfigFromValues({
      ...DEFAULT_VALUES,
      separationNotRequester: true,
      separationDistinctFromNodeIds: ["node-legal"],
    });

    expect(config.separationOfDuties).toEqual({
      notRequester: true,
      distinctFromNodes: ["node-legal"],
    });
  });

  it("opens a node with no rules as all off", () => {
    expect(approvalValuesFromConfig({})).toMatchObject({
      separationNotRequester: false,
      separationNotParticipant: false,
      separationDistinctFromNodeIds: [],
    });
  });

  it("reads the saved rules back into the form", () => {
    const values = approvalValuesFromConfig({
      separationOfDuties: { notParticipant: true, distinctFromNodes: ["node-legal"] },
    });

    expect(values).toMatchObject({
      separationNotRequester: false,
      separationNotParticipant: true,
      separationDistinctFromNodeIds: ["node-legal"],
    });
  });
});

describe("earlierApprovalSteps", () => {
  it("offers only the approval steps before this one", () => {
    const steps = earlierApprovalSteps([
      { nodeId: "a", stepLabel: "Draft", type: "conversational" },
      { nodeId: "b", stepLabel: "Legal review", type: "approval" },
      { nodeId: "c", stepLabel: "Finance review", type: "approval" },
    ]);

    expect(steps.map((step) => step.nodeId)).toEqual(["b", "c"]);
  });
});
