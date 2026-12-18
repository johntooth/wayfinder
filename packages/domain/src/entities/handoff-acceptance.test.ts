import { describe, expect, it } from "vitest";
import {
  acceptedSourceFlowIds,
  acceptedSourcesFrom,
  canNameAcrossOrganisations,
  isAnotherOrganisation,
  sourceAllowsCaseAnalysis,
} from "./handoff-acceptance";

describe("acceptedSourceFlowIds", () => {
  it("reads plain ids and entries alike", () => {
    expect(acceptedSourceFlowIds(["flow-a", { flowId: "flow-b", allowCaseAnalysis: true }])).toEqual(["flow-a", "flow-b"]);
  });

  it("reads nothing as none", () => {
    expect(acceptedSourceFlowIds(undefined)).toEqual([]);
  });
});

describe("sourceAllowsCaseAnalysis", () => {
  it("is off for a plain id", () => {
    expect(sourceAllowsCaseAnalysis(["flow-a"], "flow-a")).toBe(false);
  });

  it("is off for an entry that does not say", () => {
    expect(sourceAllowsCaseAnalysis([{ flowId: "flow-a" }], "flow-a")).toBe(false);
  });

  it("is on only for the flow the entry names", () => {
    const accepted = [{ flowId: "flow-a", allowCaseAnalysis: true }, "flow-b"];

    expect(sourceAllowsCaseAnalysis(accepted, "flow-a")).toBe(true);
    expect(sourceAllowsCaseAnalysis(accepted, "flow-b")).toBe(false);
    expect(sourceAllowsCaseAnalysis(accepted, "flow-c")).toBe(false);
  });

  it("is off when nothing is accepted", () => {
    expect(sourceAllowsCaseAnalysis(undefined, "flow-a")).toBe(false);
  });
});

describe("acceptedSourcesFrom", () => {
  it("stores a source that does not allow analysis as a plain id", () => {
    expect(acceptedSourcesFrom(["flow-a", "flow-b"], ["flow-b"])).toEqual(["flow-a", { flowId: "flow-b", allowCaseAnalysis: true }]);
  });

  it("ignores an analysis choice for a flow that is not accepted", () => {
    expect(acceptedSourcesFrom(["flow-a"], ["flow-z"])).toEqual(["flow-a"]);
  });
});

describe("isAnotherOrganisation", () => {
  it("is false within one organisation", () => {
    expect(isAnotherOrganisation("org-1", "org-1")).toBe(false);
  });

  it("is false when neither belongs to one", () => {
    expect(isAnotherOrganisation(null, null)).toBe(false);
  });

  it("is true across two organisations", () => {
    expect(isAnotherOrganisation("org-1", "org-2")).toBe(true);
  });

  it("treats an unaffiliated owner as outside any organisation", () => {
    expect(isAnotherOrganisation("org-1", null)).toBe(true);
  });
});

describe("canNameAcrossOrganisations", () => {
  it("allows a flow in the same organisation without the permission", () => {
    expect(canNameAcrossOrganisations({ isAdmin: false, holdsPermission: false, anotherOrganisation: false })).toEqual({ allowed: true });
  });

  it("refuses another organisation without the permission", () => {
    expect(canNameAcrossOrganisations({ isAdmin: false, holdsPermission: false, anotherOrganisation: true })).toEqual({
      allowed: false,
      reason: "You do not have permission to hand off to or accept handoffs from another organisation.",
    });
  });

  it("allows another organisation with the permission", () => {
    expect(canNameAcrossOrganisations({ isAdmin: false, holdsPermission: true, anotherOrganisation: true })).toEqual({ allowed: true });
  });

  it("allows an admin", () => {
    expect(canNameAcrossOrganisations({ isAdmin: true, holdsPermission: false, anotherOrganisation: true })).toEqual({ allowed: true });
  });
});
