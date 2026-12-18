import { describe, expect, it } from "vitest";
import {
  acceptsHandoffFrom,
  canConfigureHandoff,
  handoffTargetsOf,
  selectCarriedUploads,
  validateHandoffNodeConfig,
} from "./handoff-node";
import type { HandoffTarget } from "./flow-node";

const target = (overrides: Partial<HandoffTarget> = {}): HandoffTarget => ({
  flowId: "flow-b",
  inputMapping: {},
  mode: "continue",
  assignee: { mode: "source_owner" },
  ...overrides,
});

describe("acceptsHandoffFrom", () => {
  it("accepts a source flow the target names", () => {
    expect(acceptsHandoffFrom(["flow-a"], "flow-a")).toBe(true);
  });

  it("refuses a source flow the target does not name", () => {
    expect(acceptsHandoffFrom(["flow-c"], "flow-a")).toBe(false);
  });

  it("accepts nothing when the target has declared no list", () => {
    expect(acceptsHandoffFrom(undefined, "flow-a")).toBe(false);
    expect(acceptsHandoffFrom([], "flow-a")).toBe(false);
  });
});

describe("canConfigureHandoff", () => {
  const author = { isAdmin: false, holdsPermission: true, canEditSource: true, canDiscoverTarget: true };

  it("lets an author with the permission, who owns the source and sees the target, configure it", () => {
    expect(canConfigureHandoff(author)).toEqual({ allowed: true });
  });

  it("refuses an author without the flow:handoff permission", () => {
    const decision = canConfigureHandoff({ ...author, holdsPermission: false });

    expect(decision).toEqual({ allowed: false, reason: "You do not have permission to hand off between flows." });
  });

  it("refuses an author who cannot discover the target flow", () => {
    const decision = canConfigureHandoff({ ...author, canDiscoverTarget: false });

    expect(decision).toEqual({ allowed: false, reason: "You cannot see the flow this step hands off to." });
  });

  it("refuses an author who cannot edit the source flow", () => {
    const decision = canConfigureHandoff({ ...author, canEditSource: false });

    expect(decision.allowed).toBe(false);
  });

  it("lets an admin configure any flow without the permission", () => {
    const decision = canConfigureHandoff({
      isAdmin: true,
      holdsPermission: false,
      canEditSource: false,
      canDiscoverTarget: false,
    });

    expect(decision).toEqual({ allowed: true });
  });
});

describe("handoffTargetsOf", () => {
  it("reads the targets of a stored config", () => {
    expect(handoffTargetsOf({ targets: [target()] })).toHaveLength(1);
  });

  it("reads a config with no targets as none", () => {
    expect(handoffTargetsOf({})).toEqual([]);
    expect(handoffTargetsOf({ targets: "nope" })).toEqual([]);
  });
});

describe("validateHandoffNodeConfig", () => {
  it("accepts a step with one complete target", () => {
    expect(validateHandoffNodeConfig({ targets: [target()] })).toEqual([]);
  });

  it("asks for at least one target", () => {
    expect(validateHandoffNodeConfig({ targets: [] })).toEqual(["Choose at least one flow to hand off to."]);
  });

  it("flags a target with no flow chosen", () => {
    const problems = validateHandoffNodeConfig({ targets: [target({ flowId: "" })] });

    expect(problems).toEqual(["Target 1 has no flow chosen."]);
  });

  it("flags a named-user assignee with no user", () => {
    const problems = validateHandoffNodeConfig({
      targets: [target({ assignee: { mode: "named_user", userId: "" } })],
    });

    expect(problems).toEqual(["Target 1 names a user to assign but none is chosen."]);
  });

  it("flags a target with no owner chosen", () => {
    const problems = validateHandoffNodeConfig({
      targets: [{ ...target(), assignee: undefined } as unknown as HandoffTarget],
    });

    expect(problems).toEqual(["Target 1 has no owner chosen."]);
  });

  it("accepts a target the step waits on", () => {
    expect(validateHandoffNodeConfig({ targets: [target({ mode: "wait" })] })).toEqual([]);
  });

  it("flags a mode that is neither continue nor wait", () => {
    const problems = validateHandoffNodeConfig({
      targets: [{ ...target(), mode: "later" } as unknown as HandoffTarget],
    });

    expect(problems).toEqual(["Target 1 must either continue or wait for a result."]);
  });

  it("accepts a target that fills a contribution slot", () => {
    expect(validateHandoffNodeConfig({ targets: [target({ slot: "finance" })] })).toEqual([]);
  });

  it("flags a waiting target that also names a slot, since the wait is its own join", () => {
    const problems = validateHandoffNodeConfig({ targets: [target({ mode: "wait", slot: "finance" })] });

    expect(problems).toEqual(["Target 1 waits for a result, so it cannot also fill a contribution slot."]);
  });

  it("flags two targets that wait on the same flow, which the step could not tell apart", () => {
    const problems = validateHandoffNodeConfig({
      targets: [target({ mode: "wait" }), target({ mode: "wait" })],
    });

    expect(problems).toEqual(["Target 2 repeats a flow this step already waits on."]);
  });
});

describe("validateHandoffNodeConfig — carried documents", () => {
  it("accepts a target that carries every upload", () => {
    expect(validateHandoffNodeConfig({ targets: [target({ carryDocuments: "all" })] })).toEqual([]);
  });

  it("accepts a target that carries the uploads of chosen steps", () => {
    const carrying = target({ carryDocuments: "selected", carryFromSteps: ["step-1"] });

    expect(validateHandoffNodeConfig({ targets: [carrying] })).toEqual([]);
  });

  it("asks which steps' uploads to carry when selected carries none", () => {
    const problems = validateHandoffNodeConfig({
      targets: [target({ carryDocuments: "selected", carryFromSteps: [] })],
    });

    expect(problems).toEqual(["Target 1 carries selected documents but no step is chosen."]);
  });
});

describe("selectCarriedUploads", () => {
  const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 10, minute));
  const messages = [
    { stepNodeId: "step-1", createdAt: at(0) },
    { stepNodeId: "step-2", createdAt: at(10) },
  ];
  const uploads = [
    { id: "early", createdAt: at(5) },
    { id: "late", createdAt: at(15) },
  ];

  it("carries nothing unless the target asks for documents", () => {
    expect(selectCarriedUploads(target(), uploads, messages)).toEqual([]);
    expect(selectCarriedUploads(target({ carryDocuments: "none" }), uploads, messages)).toEqual([]);
  });

  it("carries every upload when the target asks for all", () => {
    expect(selectCarriedUploads(target({ carryDocuments: "all" }), uploads, messages)).toEqual(uploads);
  });

  it("carries only the uploads made during the chosen steps", () => {
    const carrying = target({ carryDocuments: "selected", carryFromSteps: ["step-2"] });

    expect(selectCarriedUploads(carrying, uploads, messages)).toEqual([uploads[1]]);
  });
});
