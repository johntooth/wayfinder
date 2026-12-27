import { describe, expect, it } from "vitest";
import {
  ASSIGNEE_OPTIONS,
  assigneeFromChoice,
  emptyTargetForm,
  handoffConfigFromForm,
  handoffFormFromConfig,
  handoffSubtitle,
  setTargetFlow,
} from "./handoff-step-model";

describe("handoffSubtitle", () => {
  it("asks for a flow when the step has none", () => {
    expect(handoffSubtitle({})).toBe("No flows chosen yet");
  });

  it("counts the flows the step hands off to", () => {
    const target = { flowId: "b", inputMapping: {}, mode: "continue", assignee: { mode: "source_owner" } };

    expect(handoffSubtitle({ targets: [target] })).toBe("Hands off to 1 flow");
    expect(handoffSubtitle({ targets: [target, { ...target, flowId: "c" }] })).toBe("Hands off to 2 flows");
  });
});

describe("handoffFormFromConfig", () => {
  it("opens an empty step on one blank target", () => {
    expect(handoffFormFromConfig({}).targets).toEqual([emptyTargetForm()]);
  });

  it("reads the saved targets back", () => {
    const form = handoffFormFromConfig({
      targets: [{ flowId: "b", inputMapping: { amount: { kind: "literal", value: "1" } }, mode: "continue", assignee: { mode: "named_user", userId: "u1" } }],
    });

    expect(form.targets[0]).toEqual({
      flowId: "b",
      inputMapping: { amount: { kind: "literal", value: "1" } },
      assignee: { mode: "named_user", userId: "u1" },
    });
  });
});

describe("setTargetFlow", () => {
  it("binds each declared input of the chosen flow to none, keeping the sources already chosen", () => {
    const target = { ...emptyTargetForm(), inputMapping: { amount: { kind: "literal", value: "9" } as const } };

    const next = setTargetFlow(target, "b", [
      { key: "amount", label: "Amount", type: "number", required: true },
      { key: "note", label: "Note", type: "text", required: false },
    ]);

    expect(next.flowId).toBe("b");
    expect(next.inputMapping).toEqual({ amount: { kind: "literal", value: "9" }, note: { kind: "none" } });
  });

  it("drops mappings for inputs the new flow does not declare", () => {
    const target = { ...emptyTargetForm(), inputMapping: { gone: { kind: "ai" } as const } };

    expect(setTargetFlow(target, "b", []).inputMapping).toEqual({});
  });
});

describe("assigneeFromChoice", () => {
  it("keeps the role hint and user a mode needs and drops the rest", () => {
    expect(assigneeFromChoice("dynamic", { mode: "source_owner" })).toEqual({ mode: "dynamic", roleHint: "" });
    expect(assigneeFromChoice("named_user", { mode: "source_owner" })).toEqual({ mode: "named_user", userId: "" });
    expect(assigneeFromChoice("source_owner", { mode: "named_user", userId: "u1" })).toEqual({ mode: "source_owner" });
  });

  it("offers every way of choosing the owner", () => {
    expect(ASSIGNEE_OPTIONS.map((option) => option.value)).toEqual([
      "source_owner",
      "first_level_supervisor",
      "second_level_supervisor",
      "dynamic",
      "named_user",
    ]);
  });
});

describe("handoffConfigFromForm", () => {
  it("builds a continue target from each row", () => {
    const { config, problems } = handoffConfigFromForm({
      targets: [{ flowId: "b", inputMapping: {}, assignee: { mode: "source_owner" } }],
    });

    expect(problems).toEqual([]);
    expect(config.targets).toEqual([
      { flowId: "b", inputMapping: {}, mode: "continue", assignee: { mode: "source_owner" } },
    ]);
  });

  it("reports a row with no flow and a named user with nobody chosen", () => {
    const { problems } = handoffConfigFromForm({
      targets: [emptyTargetForm(), { flowId: "b", inputMapping: {}, assignee: { mode: "named_user", userId: "" } }],
    });

    expect(problems).toEqual(["Target 1 has no flow chosen.", "Target 2 names a user to assign but none is chosen."]);
  });
});
