import { describe, expect, it } from "vitest";
import {
  buildDecisionLineage,
  contributingSessionIds,
  lineageSessionIdsOf,
  type BuildDecisionLineageInput,
} from "./decision-lineage";
import type { SessionHandoff } from "./session-handoff";

const handoff = (overrides: Partial<SessionHandoff>): SessionHandoff => ({
  id: "handoff-1",
  caseId: "case-1",
  fromSessionId: "triage",
  fromNodeId: "node-handoff",
  toSessionId: "assess",
  toFlowId: "flow-assess",
  toFlowVersionId: "version-assess",
  slot: null,
  mode: "continue",
  inputs: {},
  inputsSha256: "inputs-hash",
  status: "delivered",
  result: null,
  resultSha256: null,
  carriedDocuments: [],
  createdAt: new Date(0),
  updatedAt: new Date(0),
  ...overrides,
});

const session = (id: string, flowId = `flow-${id}`) => ({
  id,
  flowId,
  flowName: `Flow ${id}`,
  flowVersionId: `version-${id}`,
  assigneeUserId: `user-${id}`,
  outcome: "complete",
});

const baseInput = (overrides: Partial<BuildDecisionLineageInput> = {}): BuildDecisionLineageInput => ({
  decidingSessionId: "sign-off",
  decidedAt: "2026-12-17T01:00:00.000Z",
  sessions: [session("triage"), session("assess"), session("sign-off"), session("sibling")],
  handoffs: [
    handoff({ id: "h1", fromSessionId: "triage", toSessionId: "assess" }),
    handoff({ id: "h2", fromSessionId: "assess", toSessionId: "sign-off", inputsSha256: "h2-inputs", resultSha256: "h2-result" }),
    handoff({ id: "h3", fromSessionId: "triage", toSessionId: "sibling" }),
  ],
  approvals: [],
  uploads: [],
  generatedDocuments: [],
  analyseRuns: [],
  knowledge: [],
  ...overrides,
});

describe("contributingSessionIds", () => {
  it("walks upstream from the deciding session, leaving out siblings in the same case", () => {
    expect(contributingSessionIds("sign-off", baseInput().handoffs)).toEqual(["sign-off", "assess", "triage"]);
  });

  it("does not follow a handoff that never reached a session", () => {
    const handoffs = [handoff({ fromSessionId: "triage", toSessionId: null, status: "failed" })];

    expect(contributingSessionIds("sign-off", handoffs)).toEqual(["sign-off"]);
  });

  it("does not follow a failed handoff even if it recorded a target", () => {
    const handoffs = [handoff({ fromSessionId: "triage", toSessionId: "sign-off", status: "failed" })];

    expect(contributingSessionIds("sign-off", handoffs)).toEqual(["sign-off"]);
  });

  it("stops at a loop instead of walking it forever", () => {
    const handoffs = [
      handoff({ id: "a", fromSessionId: "assess", toSessionId: "sign-off" }),
      handoff({ id: "b", fromSessionId: "sign-off", toSessionId: "assess" }),
    ];

    expect(contributingSessionIds("sign-off", handoffs)).toEqual(["sign-off", "assess"]);
  });
});

describe("buildDecisionLineage", () => {
  it("keeps a superseded handoff beside the one that replaced it, marked as superseded", () => {
    const handoffs = [
      handoff({ id: "old", fromSessionId: "triage", toSessionId: "sign-off", status: "superseded" }),
      handoff({ id: "new", fromSessionId: "triage", toSessionId: "sign-off" }),
    ];

    const lineage = buildDecisionLineage(baseInput({ handoffs }))!;

    expect(lineage.handoffs.map((entry) => [entry.id, entry.superseded])).toEqual([
      ["old", true],
      ["new", false],
    ]);
  });

  it("records nothing for a decision in a session no handoff fed", () => {
    expect(buildDecisionLineage(baseInput({ handoffs: [] }))).toBeNull();
  });

  it("lists each contributing session with its flow, version, assignee and outcome", () => {
    const lineage = buildDecisionLineage(baseInput())!;

    expect(lineage.decidingSessionId).toBe("sign-off");
    expect(lineage.sessions.map((entry) => entry.id)).toEqual(["sign-off", "assess", "triage"]);
    expect(lineage.sessions[1]).toEqual({
      id: "assess",
      flowId: "flow-assess",
      flowName: "Flow assess",
      flowVersionId: "version-assess",
      assigneeUserId: "user-assess",
      outcome: "complete",
    });
  });

  it("lists the handoffs between contributing sessions with their input and result hashes", () => {
    const lineage = buildDecisionLineage(baseInput())!;

    expect(lineage.handoffs.map((entry) => entry.id)).toEqual(["h1", "h2"]);
    expect(lineage.handoffs[1]).toMatchObject({
      fromSessionId: "assess",
      toSessionId: "sign-off",
      inputsSha256: "h2-inputs",
      resultSha256: "h2-result",
    });
  });

  it("lists the approvals of contributing sessions only", () => {
    const approval = (id: string, sessionId: string) => ({
      id,
      sessionId,
      nodeId: "node-approval",
      decision: "approved",
      decidedByUserId: "approver-1",
      decidedAt: "2026-12-16T01:00:00.000Z",
      signatureMethod: "certificate",
    });

    const lineage = buildDecisionLineage(
      baseInput({ approvals: [approval("a1", "assess"), approval("a2", "sibling")] }),
    )!;

    expect(lineage.approvals.map((entry) => entry.id)).toEqual(["a1"]);
  });

  it("lists uploads and generated documents with their hashes, and marks an unhashed upload", () => {
    const lineage = buildDecisionLineage(
      baseInput({
        uploads: [
          { id: "u1", sessionId: "triage", stepNodeId: "step-1", filename: "claim.pdf", sha256: "claim-hash" },
          { id: "u2", sessionId: "triage", stepNodeId: null, filename: "old.pdf", sha256: null },
          { id: "u3", sessionId: "sibling", stepNodeId: null, filename: "other.pdf", sha256: "other" },
        ],
        generatedDocuments: [{ sessionId: "assess", stepNodeId: "step-2", filename: "report.docx", sha256: "report-hash" }],
      }),
    )!;

    expect(lineage.documents).toEqual([
      { sessionId: "triage", stepNodeId: "step-1", kind: "upload", filename: "claim.pdf", sha256: "claim-hash" },
      { sessionId: "triage", stepNodeId: null, kind: "upload", filename: "old.pdf", sha256: "unhashed" },
      { sessionId: "assess", stepNodeId: "step-2", kind: "generated", filename: "report.docx", sha256: "report-hash" },
    ]);
  });

  it("lists analyse runs with the model that produced them", () => {
    const lineage = buildDecisionLineage(
      baseInput({
        analyseRuns: [
          { id: "run-1", sessionId: "assess", nodeId: "step-3", model: "model-x" },
          { id: "run-2", sessionId: "sibling", nodeId: "step-3", model: "model-y" },
        ],
      }),
    )!;

    expect(lineage.analyseRuns).toEqual([{ id: "run-1", sessionId: "assess", nodeId: "step-3", model: "model-x" }]);
  });

  it("lists the knowledge used once across sessions, by reference and hash only", () => {
    const chunk = (chunkId: string, score: number) => ({
      chunkId,
      chunkVersion: 2,
      source: "policy.pdf",
      sourceType: "flow_context_doc" as const,
      score,
    });
    const lineage = buildDecisionLineage(
      baseInput({
        knowledge: [
          {
            sessionId: "assess",
            contextDocs: [{ id: "doc-1", filename: "policy.pdf", sha256: "policy-hash" }],
            chunks: [chunk("c1", 0.5)],
            injected: [],
          },
          {
            sessionId: "triage",
            contextDocs: [{ id: "doc-1", filename: "policy.pdf", sha256: "policy-hash" }, { id: "doc-2", filename: "old.pdf", sha256: null }],
            chunks: [chunk("c1", 0.9), chunk("c2", 0.4)],
            injected: [{ kind: "session_upload", id: "u1", filename: "claim.pdf", sha256: "claim-hash" }],
          },
          { sessionId: "sibling", contextDocs: [{ id: "doc-9", filename: "x.pdf", sha256: "x" }], chunks: [], injected: [] },
        ],
      }),
    )!;

    expect(lineage.knowledge.documents).toEqual([
      { id: "doc-1", filename: "policy.pdf", sha256: "policy-hash" },
      { id: "doc-2", filename: "old.pdf", sha256: "unhashed" },
    ]);
    expect(lineage.knowledge.chunks).toEqual([
      { chunkId: "c1", chunkVersion: 2, source: "policy.pdf", sourceType: "flow_context_doc", sessionIds: ["assess", "triage"] },
      { chunkId: "c2", chunkVersion: 2, source: "policy.pdf", sourceType: "flow_context_doc", sessionIds: ["triage"] },
    ]);
    expect(lineage.knowledge.injected).toEqual([
      { kind: "session_upload", id: "u1", filename: "claim.pdf", sha256: "claim-hash" },
    ]);
  });

  it("does not change the input it was given", () => {
    const input = baseInput();
    const before = JSON.stringify(input);

    buildDecisionLineage(input);

    expect(JSON.stringify(input)).toBe(before);
  });
});

describe("lineageSessionIdsOf", () => {
  it("reads the session ids a frozen record names", () => {
    const record = { lineage: { sessions: [{ id: "a" }, { id: "b" }] } };

    expect(lineageSessionIdsOf(record)).toEqual(["a", "b"]);
  });

  it("reads a record with no lineage, or none at all, as naming no sessions", () => {
    expect(lineageSessionIdsOf({ other: true })).toEqual([]);
    expect(lineageSessionIdsOf(null)).toEqual([]);
  });
});
