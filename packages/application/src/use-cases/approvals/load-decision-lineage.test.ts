import { describe, expect, it, vi } from "vitest";
import { domainError, err, ok } from "@wayfinder/domain";
import type {
  Approval,
  ExtractionRun,
  FlowVersion,
  Session,
  SessionHandoff,
  SessionMessage,
  SessionUpload,
} from "@wayfinder/domain";
import { DRAWN_SIGNATURE_PATH_KEY, SIGNATURE_FIELD_KEY } from "./approval-record-keys";
import { LoadDecisionLineage, signatureMethodOf, type LoadDecisionLineageDeps } from "./load-decision-lineage";

const at = new Date("2026-12-16T00:00:00.000Z");

const session = (id: string): Session =>
  ({ id, flowId: `flow-${id}`, userId: `user-${id}`, status: "complete", flowVersionId: `version-${id}` }) as Session;

const handoff = (overrides: Partial<SessionHandoff>): SessionHandoff => ({
  id: "h1",
  caseId: "case-1",
  fromSessionId: "triage",
  fromNodeId: "node-handoff",
  toSessionId: "sign-off",
  toFlowId: "flow-sign-off",
  toFlowVersionId: "version-sign-off",
  slot: null,
  mode: "continue",
  inputs: {},
  inputsSha256: "inputs-hash",
  status: "completed",
  result: null,
  resultSha256: null,
  carriedDocuments: [],
  createdAt: at,
  updatedAt: at,
  ...overrides,
});

const version = (id: string, nodeIds: string[] = []): FlowVersion =>
  ({
    id,
    flowId: `flow-${id}`,
    snapshot: {
      flow: { name: `Name ${id}`, contextDocs: [{ id: `doc-${id}`, filename: "policy.pdf", sha256: "policy-hash" }] },
      nodes: nodeIds.map((nodeId) => ({ id: nodeId, type: "analyse", name: nodeId, config: {} })),
      edges: [],
    },
  }) as unknown as FlowVersion;

const upload = (overrides: Partial<SessionUpload>): SessionUpload =>
  ({
    id: "u1",
    sessionId: "triage",
    messageId: "m1",
    filename: "claim.pdf",
    sha256: "claim-hash",
    ...overrides,
  }) as SessionUpload;

const message = (overrides: Partial<SessionMessage>): SessionMessage =>
  ({
    id: "m1",
    sessionId: "triage",
    role: "assistant",
    content: "",
    stepNodeId: "step-1",
    document: null,
    aiPayload: null,
    ...overrides,
  }) as SessionMessage;

const decidingApproval = { id: "approval-now", sessionId: "sign-off", nodeId: "approve", status: "pending" } as Approval;

interface Scenario {
  handoffs?: SessionHandoff[];
  uploads?: Record<string, SessionUpload[]>;
  messages?: Record<string, SessionMessage[]>;
  approvals?: Record<string, Approval[]>;
  runs?: ExtractionRun[];
}

const dependenciesFor = (scenario: Scenario = {}): LoadDecisionLineageDeps => {
  const handoffs = scenario.handoffs ?? [handoff({})];
  return {
    sessions: { findById: vi.fn(async (id: string) => ok(session(id))) },
    handoffs: {
      listForSession: vi.fn(async (sessionId: string) =>
        ok(handoffs.filter((entry) => entry.fromSessionId === sessionId || entry.toSessionId === sessionId)),
      ),
      listByCase: vi.fn(async () => ok(handoffs)),
    },
    approvals: { listBySession: vi.fn(async (sessionId: string) => ok(scenario.approvals?.[sessionId] ?? [])) },
    sessionUploads: { listBySession: vi.fn(async (sessionId: string) => ok(scenario.uploads?.[sessionId] ?? [])) },
    sessionMessages: { listBySession: vi.fn(async (sessionId: string) => ok(scenario.messages?.[sessionId] ?? [])) },
    flowVersions: { getById: vi.fn(async (id: string) => ok(version(id, id === "version-triage" ? ["analyse-1"] : []))) },
    extractionRuns: {
      findSessionRun: vi.fn(async (sessionId: string, nodeId: string) =>
        ok(scenario.runs?.find((run) => run.sessionId === sessionId && run.nodeId === nodeId) ?? null),
      ),
    },
  };
};

const input = {
  approval: decidingApproval,
  decision: "approved",
  decidedByUserId: "approver-1",
  decidedAt: at,
  signatureMethod: "attestation",
};

describe("LoadDecisionLineage", () => {
  it("returns nothing for a session no handoff fed, without walking the case", async () => {
    const dependencies = dependenciesFor({ handoffs: [] });

    const result = await new LoadDecisionLineage(dependencies).execute(input);

    expect(result.data).toBeNull();
    expect(dependencies.handoffs.listByCase).not.toHaveBeenCalled();
  });

  it("includes the deciding approval as decided, and leaves other pending approvals out", async () => {
    const earlier = { id: "a0", sessionId: "triage", nodeId: "n", status: "approved", decidedByUserId: "u9", decidedAt: at, recordSnapshot: { [SIGNATURE_FIELD_KEY]: "sig" } } as unknown as Approval;
    const stillPending = { id: "a1", sessionId: "triage", nodeId: "n2", status: "pending", decidedAt: null } as Approval;
    const dependencies = dependenciesFor({
      approvals: { triage: [earlier, stillPending], "sign-off": [decidingApproval] },
    });

    const result = await new LoadDecisionLineage(dependencies).execute(input);

    expect(result.data?.approvals).toEqual([
      expect.objectContaining({ id: "approval-now", decision: "approved", decidedByUserId: "approver-1", signatureMethod: "attestation" }),
      expect.objectContaining({ id: "a0", decision: "approved", signatureMethod: "attestation" }),
    ]);
  });

  it("attributes an upload to the step of the message it accompanied, and a generated document to its message's step", async () => {
    const dependencies = dependenciesFor({
      uploads: { triage: [upload({})] },
      messages: {
        triage: [
          message({ id: "m1", stepNodeId: "step-1" }),
          message({
            id: "m2",
            stepNodeId: "step-2",
            document: { filename: "report.docx", storagePath: "p", summary: null, generatedAt: "t", sha256: "report-hash" },
          }),
        ],
      },
    });

    const result = await new LoadDecisionLineage(dependencies).execute(input);

    expect(result.data?.documents).toEqual([
      { sessionId: "triage", stepNodeId: "step-1", kind: "upload", filename: "claim.pdf", sha256: "claim-hash" },
      { sessionId: "triage", stepNodeId: "step-2", kind: "generated", filename: "report.docx", sha256: "report-hash" },
    ]);
  });

  it("records the model of each analyse run in a contributing session's pinned version", async () => {
    const dependencies = dependenciesFor({
      runs: [{ id: "run-1", sessionId: "triage", nodeId: "analyse-1", modelStamp: { model: "model-x", stagePromptDigests: {} } } as unknown as ExtractionRun],
    });

    const result = await new LoadDecisionLineage(dependencies).execute(input);

    expect(result.data?.analyseRuns).toEqual([{ id: "run-1", sessionId: "triage", nodeId: "analyse-1", model: "model-x" }]);
  });

  it("gathers the knowledge each session used from its pinned version and its turns", async () => {
    const dependencies = dependenciesFor({
      messages: {
        triage: [
          message({
            aiPayload: {
              retrievedChunks: [{ chunkId: "c1", chunkVersion: 1, source: "policy.pdf", sourceType: "flow_context_doc", score: 0.8 }],
              injectedDocuments: [{ kind: "session_upload", id: "u1", filename: "claim.pdf", sha256: "claim-hash" }],
            } as SessionMessage["aiPayload"],
          }),
        ],
      },
    });

    const result = await new LoadDecisionLineage(dependencies).execute(input);

    expect(result.data?.knowledge.chunks).toEqual([expect.objectContaining({ chunkId: "c1", sessionIds: ["triage"] })]);
    expect(result.data?.knowledge.injected).toHaveLength(1);
    expect(result.data?.knowledge.documents.map((document) => document.sha256)).toContain("policy-hash");
  });

  it("fails rather than freezing a partial lineage when a read fails", async () => {
    const dependencies = dependenciesFor();
    dependencies.sessionUploads.listBySession = vi.fn(async () => err(domainError("INFRA_FAILURE", "uploads down")));

    const result = await new LoadDecisionLineage(dependencies).execute(input);

    expect(result.error?.message).toBe("uploads down");
  });
});

describe("signatureMethodOf", () => {
  it("prefers the certificate signature's method", () => {
    expect(signatureMethodOf({ digitalSignature: { status: "signed", method: "certificate" } as Approval["digitalSignature"], recordSnapshot: null })).toBe("certificate");
  });

  it("reads a drawn signature, then an attestation, from the frozen record", () => {
    expect(signatureMethodOf({ digitalSignature: null, recordSnapshot: { [DRAWN_SIGNATURE_PATH_KEY]: "p", [SIGNATURE_FIELD_KEY]: "s" } })).toBe("drawn");
    expect(signatureMethodOf({ digitalSignature: null, recordSnapshot: { [SIGNATURE_FIELD_KEY]: "s" } })).toBe("attestation");
  });

  it("reads none when the decision carried no signature", () => {
    expect(signatureMethodOf({ digitalSignature: null, recordSnapshot: {} })).toBeNull();
  });
});
