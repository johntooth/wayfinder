import { describe, expect, it } from "vitest";
import { handoffStepRejection } from "./handoff-step-guard";

const config = (...flowIds: string[]) => ({
  targets: flowIds.map((flowId) => ({ flowId, inputMapping: {}, mode: "continue", assignee: { mode: "source_owner" } })),
});

const visible = (...flowIds: string[]) => ({
  discoverableFlowIds: async () => new Set(flowIds),
  otherOrganisationFlowIds: async () => new Set<string>(),
});

const inAnotherOrganisation = (...flowIds: string[]) => ({
  discoverableFlowIds: async () => new Set(flowIds),
  otherOrganisationFlowIds: async () => new Set(flowIds),
});

describe("handoffStepRejection", () => {
  it("lets every other step type through untouched", async () => {
    const rejection = await handoffStepRejection(visible(), { isAdmin: false, holdsPermission: false }, "email", {});

    expect(rejection).toBeNull();
  });

  it("refuses an author without the flow:handoff permission", async () => {
    const rejection = await handoffStepRejection(
      visible("flow-b"),
      { isAdmin: false, holdsPermission: false },
      "handoff",
      config("flow-b"),
    );

    expect(rejection).toEqual({ code: "FORBIDDEN", message: "You do not have permission to hand off between flows." });
  });

  it("refuses a target the author cannot discover", async () => {
    const rejection = await handoffStepRejection(
      visible("flow-c"),
      { isAdmin: false, holdsPermission: true },
      "handoff",
      config("flow-b"),
    );

    expect(rejection).toEqual({ code: "FORBIDDEN", message: "You cannot see the flow this step hands off to." });
  });

  it("accepts targets the author holds the permission for and can see", async () => {
    const rejection = await handoffStepRejection(
      visible("flow-b", "flow-c"),
      { isAdmin: false, holdsPermission: true },
      "handoff",
      config("flow-b", "flow-c"),
    );

    expect(rejection).toBeNull();
  });

  it("lets an admin configure any target", async () => {
    const rejection = await handoffStepRejection(
      visible(),
      { isAdmin: true, holdsPermission: false },
      "handoff",
      config("flow-b"),
    );

    expect(rejection).toBeNull();
  });

  it("still asks for the permission when no target is chosen yet", async () => {
    const rejection = await handoffStepRejection(
      visible(),
      { isAdmin: false, holdsPermission: false },
      "handoff",
      { targets: [] },
    );

    expect(rejection?.code).toBe("FORBIDDEN");
  });

  describe("across organisations", () => {
    it("refuses a target in another organisation without flow:handoff_cross_org", async () => {
      const rejection = await handoffStepRejection(
        inAnotherOrganisation("flow-b"),
        { isAdmin: false, holdsPermission: true },
        "handoff",
        config("flow-b"),
      );

      expect(rejection).toEqual({
        code: "FORBIDDEN",
        message: "You do not have permission to hand off to or accept handoffs from another organisation.",
      });
    });

    it("accepts a target in another organisation for an author who holds it", async () => {
      const rejection = await handoffStepRejection(
        inAnotherOrganisation("flow-b"),
        { isAdmin: false, holdsPermission: true, holdsCrossOrganisationPermission: true },
        "handoff",
        config("flow-b"),
      );

      expect(rejection).toBeNull();
    });

    it("lets an admin target another organisation", async () => {
      const rejection = await handoffStepRejection(
        inAnotherOrganisation("flow-b"),
        { isAdmin: true, holdsPermission: false },
        "handoff",
        config("flow-b"),
      );

      expect(rejection).toBeNull();
    });
  });
});
