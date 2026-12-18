import { describe, expect, it } from "vitest";
import {
  acceptanceCandidateLabel,
  toggleAcceptedSource,
  toggleCaseAnalysis,
  type AcceptanceChoice,
} from "./handoff-acceptance-model";

const choice = (sourceFlowIds: string[], caseAnalysisFlowIds: string[] = []): AcceptanceChoice => ({
  sourceFlowIds,
  caseAnalysisFlowIds,
});

describe("toggleAcceptedSource", () => {
  it("adds a source", () => {
    expect(toggleAcceptedSource(choice(["a"]), "b")).toEqual(choice(["a", "b"]));
  });

  it("removes a source, and with it the permission to analyse its documents", () => {
    expect(toggleAcceptedSource(choice(["a", "b"], ["b"]), "b")).toEqual(choice(["a"]));
  });
});

describe("toggleCaseAnalysis", () => {
  it("allows analysis for an accepted source", () => {
    expect(toggleCaseAnalysis(choice(["a"]), "a")).toEqual(choice(["a"], ["a"]));
  });

  it("turns it off again", () => {
    expect(toggleCaseAnalysis(choice(["a"], ["a"]), "a")).toEqual(choice(["a"]));
  });

  it("ignores a flow that is not accepted", () => {
    expect(toggleCaseAnalysis(choice(["a"]), "z")).toEqual(choice(["a"]));
  });
});

describe("acceptanceCandidateLabel", () => {
  it("marks another organisation's flow", () => {
    expect(acceptanceCandidateLabel({ name: "Partner review", otherOrganisation: true })).toBe("Partner review (another organisation)");
    expect(acceptanceCandidateLabel({ name: "Triage", otherOrganisation: false })).toBe("Triage");
  });
});
