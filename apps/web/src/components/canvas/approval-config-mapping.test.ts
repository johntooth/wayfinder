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
      separationDistinctInCase: false,
    });
  });

  it("stores the case rule only when it is switched on", () => {
    expect(approvalConfigFromValues({ ...DEFAULT_VALUES, separationDistinctInCase: true }).separationOfDuties).toEqual({
      distinctInCase: true,
    });
    expect(approvalConfigFromValues(DEFAULT_VALUES)).not.toHaveProperty("separationOfDuties");
  });

  it("reads the case rule back into the form", () => {
    expect(approvalValuesFromConfig({ separationOfDuties: { distinctInCase: true } })).toMatchObject({
      separationDistinctInCase: true,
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

describe("recent sign-in in the approval config", () => {
  it("stores nothing when the window is left blank", () => {
    expect(approvalConfigFromValues(DEFAULT_VALUES)).not.toHaveProperty("requireRecentSignIn");
  });

  it("stores the window in minutes when one is given", () => {
    const config = approvalConfigFromValues({ ...DEFAULT_VALUES, requireRecentSignInMinutes: "15" });

    expect(config.requireRecentSignIn).toBe(15);
  });

  it.each(["0", "-5", "abc", "1.5", "  "])("stores nothing for %j, which is not a whole number of minutes", (typed) => {
    const config = approvalConfigFromValues({ ...DEFAULT_VALUES, requireRecentSignInMinutes: typed });

    expect(config).not.toHaveProperty("requireRecentSignIn");
  });

  it("opens a node with no window with the field blank", () => {
    expect(approvalValuesFromConfig({}).requireRecentSignInMinutes).toBe("");
  });

  it("reads the saved window back into the field", () => {
    expect(approvalValuesFromConfig({ requireRecentSignIn: 15 }).requireRecentSignInMinutes).toBe("15");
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
