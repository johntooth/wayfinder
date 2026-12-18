import { describe, expect, it } from "vitest";
import type { DecisionLineage } from "@wayfinder/domain";
import { buildLineageView } from "./decision-lineage-view";

const lineage: DecisionLineage = {
  decidingSessionId: "sign-off",
  decidedAt: "2026-12-17T01:00:00.000Z",
  sessions: [
    { id: "sign-off", flowId: "f2", flowName: "Sign off", flowVersionId: "v2", assigneeUserId: "u2", outcome: "complete" },
    { id: "triage", flowId: "f1", flowName: "Triage", flowVersionId: "v1", assigneeUserId: "u1", outcome: "complete" },
  ],
  approvals: [
    { id: "a1", sessionId: "triage", nodeId: "n", decision: "approved", decidedByUserId: "u9", decidedAt: null, signatureMethod: "drawn" },
  ],
  handoffs: [
    { id: "h1", fromSessionId: "triage", fromNodeId: "n", toSessionId: "sign-off", inputsSha256: "in", resultSha256: "out", carriedDocuments: [], superseded: false },
  ],
  documents: [
    { sessionId: "triage", stepNodeId: "step-1", kind: "upload", filename: "claim.pdf", sha256: "claim-hash" },
  ],
  analyseRuns: [{ id: "run-1", sessionId: "triage", nodeId: "n", model: "model-x" }],
  knowledge: {
    documents: [{ id: "d1", filename: "policy.pdf", sha256: "policy-hash" }],
    chunks: [],
    injected: [],
  },
};

const payloads = new Map([["h1", { inputs: { amount: 10 }, result: { verdict: "ok" } }]]);

const view = (openable: string[], canAudit = false, otherOrganisation: string[] = []) =>
  buildLineageView({
    lineage,
    handoffPayloads: payloads,
    openableSessionIds: new Set(openable),
    otherOrganisationSessionIds: new Set(otherOrganisation),
    canAudit,
  });

describe("buildLineageView", () => {
  it("gives a session the viewer can open its full detail", () => {
    const triage = view(["sign-off", "triage"]).sessions.find((entry) => entry.session.id === "triage")!;

    expect(triage.access).toBe("full");
    expect(triage.approvals).toHaveLength(1);
    expect(triage.analyseRuns).toHaveLength(1);
    expect(triage.documents).toEqual([
      { kind: "upload", sha256: "claim-hash", filename: "claim.pdf", stepNodeId: "step-1" },
    ]);
  });

  it("gives a session the viewer cannot open its outcome and hashes only", () => {
    const triage = view(["sign-off"]).sessions.find((entry) => entry.session.id === "triage")!;

    expect(triage.access).toBe("summary");
    expect(triage.session.outcome).toBe("complete");
    expect(triage.approvals).toEqual([]);
    expect(triage.analyseRuns).toEqual([]);
    expect(triage.documents).toEqual([{ kind: "upload", sha256: "claim-hash", filename: null, stepNodeId: null }]);
  });

  it("marks the sessions that belong to another organisation", () => {
    const sessions = view(["sign-off"], false, ["triage"]).sessions;

    expect(sessions.map((entry) => [entry.session.id, entry.otherOrganisation])).toEqual([
      ["sign-off", false],
      ["triage", true],
    ]);
  });

  it("still shows a session from another organisation as outcome and hashes only to a viewer who cannot open it", () => {
    const triage = view(["sign-off"], false, ["triage"]).sessions.find((entry) => entry.session.id === "triage")!;

    expect(triage).toMatchObject({ access: "summary", approvals: [], analyseRuns: [] });
    expect(triage.documents).toEqual([{ kind: "upload", sha256: "claim-hash", filename: null, stepNodeId: null }]);
  });

  it("shows every handoff's payload and hashes whatever the viewer can open", () => {
    expect(view(["sign-off"]).handoffs).toEqual([
      expect.objectContaining({ id: "h1", inputsSha256: "in", resultSha256: "out", inputs: { amount: 10 }, result: { verdict: "ok" } }),
    ]);
  });

  it("carries whether a handoff was replaced by a change request", () => {
    const replaced = { ...lineage, handoffs: [{ ...lineage.handoffs[0]!, superseded: true }] };

    const handoffs = buildLineageView({ lineage: replaced, handoffPayloads: payloads, openableSessionIds: new Set(), otherOrganisationSessionIds: new Set(), canAudit: false }).handoffs;

    expect(handoffs[0]).toMatchObject({ superseded: true });
  });

  it("shows an auditor everything", () => {
    const audited = view([], true);

    expect(audited.sessions.every((entry) => entry.access === "full")).toBe(true);
    expect(audited.knowledge).not.toBeNull();
  });

  it("keeps the knowledge back from someone who cannot open the deciding session", () => {
    expect(view(["triage"]).knowledge).toBeNull();
    expect(view(["sign-off"]).knowledge).toEqual(lineage.knowledge);
  });

  it("reads a payload that is no longer held as absent rather than failing", () => {
    const result = buildLineageView({ lineage, handoffPayloads: new Map(), openableSessionIds: new Set(), otherOrganisationSessionIds: new Set(), canAudit: false });

    expect(result.handoffs[0]).toMatchObject({ inputs: null, result: null });
  });
});
