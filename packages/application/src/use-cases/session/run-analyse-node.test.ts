import { describe, expect, it, vi } from "vitest";
import {
  domainError,
  err,
  ok,
  type AnalyseNodeConfig,
  type ExtractionRun,
  type FlowNode,
  type Session,
  type SessionMessage,
  type SessionUpload,
} from "@wayfinder/domain";
import { RunAnalyseNode } from "./run-analyse-node";

const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 10, minute));

const config: AnalyseNodeConfig = {
  fields: [
    {
      label: "Supplier",
      annotation: "Supplier (text)",
      instruction: "Legal name.",
      doneWhen: null,
    },
  ],
  rules: [{ id: "has_insurance", description: "Holds insurance.", severity: "high" }],
  instruction: "Read the tender.",
};

const node = (overrides: Partial<AnalyseNodeConfig> = {}): FlowNode => ({
  id: "node-analyse",
  flowId: "flow-1",
  type: "analyse",
  name: "Analyse tenders",
  colour: null,
  positionX: 0,
  positionY: 0,
  config: { ...config, ...overrides } as unknown as Record<string, unknown>,
  createdAt: at(0),
  updatedAt: at(0),
});

const session = (overrides: Partial<Session> = {}): Session =>
  ({
    id: "session-1",
    flowId: "flow-1",
    userId: "user-1",
    status: "active",
    title: "Tender review",
    currentNodeId: "node-analyse",
    graphCheckpoint: null,
    pendingExecutions: {},
    flowVersionId: "version-1",
    version: 3,
    createdAt: at(0),
    updatedAt: at(0),
    ...overrides,
  }) as Session;

const upload = (id: string, minute: number): SessionUpload => ({
  id,
  sessionId: "session-1",
  messageId: null,
  filename: `${id}.pdf`,
  mimeType: "application/pdf",
  sizeBytes: 10,
  storagePath: `session/session-1/${id}.pdf`,
  extractedText: "text",
  extractionStatus: "complete",
  createdAt: at(minute),
});

const message = (stepNodeId: string, minute: number): SessionMessage =>
  ({
    id: `m${minute}`,
    sessionId: "session-1",
    role: "user",
    content: "x",
    confidence: null,
    stepNodeId,
    document: null,
    createdAt: at(minute),
  }) as SessionMessage;

const run: ExtractionRun = {
  id: "run-1",
  flowId: "flow-1",
  flowVersionId: "version-1",
  initiatedByUserId: "user-1",
  mode: "full",
  status: "running",
  previewBoundary: 0,
  totalCount: 2,
  doneCount: 0,
  failedCount: 0,
  unreadableCount: 0,
  costUsd: 0,
  sessionId: "session-1",
  nodeId: "node-analyse",
};

const build = (
  options: {
    current?: Session;
    uploads?: SessionUpload[];
    startError?: boolean;
    contributed?: Array<{ filename: string; treePath: string; storageKey: string; mimeType: string }>;
  } = {},
) => {
  let stored = options.current ?? session();
  const sessions = {
    findById: vi.fn(async () => ok(stored)),
    update: vi.fn(async (_id: string, patch: Partial<Session>) => {
      stored = { ...stored, ...patch } as Session;
      return ok(stored);
    }),
  };
  const sessionUploads = {
    listBySession: vi.fn(async () => ok(options.uploads ?? [upload("u1", 5), upload("u2", 6)])),
  };
  const startSessionRun = {
    execute: vi.fn(async () =>
      options.startError ? err(domainError("VALIDATION_FAILED", "too big")) : ok(run),
    ),
  };
  const runs = { updateRunStatus: vi.fn(async () => ok(undefined)) };
  const contributions = { execute: vi.fn(async () => ok(options.contributed ?? [])) };
  const useCase = new RunAnalyseNode(
    sessions as never,
    sessionUploads as never,
    startSessionRun as never,
    runs as never,
    {
      resolveModel: async () => "model-1",
      now: () => at(40),
    },
    contributions as never,
  );
  return { useCase, sessions, startSessionRun, runs, contributions, getSession: () => stored };
};

const input = (overrides: { node?: FlowNode; messages?: SessionMessage[] } = {}) => ({
  session: session(),
  flow: { id: "flow-1" } as never,
  node: overrides.node ?? node(),
  messages: overrides.messages ?? [message("upload-step", 0)],
  userId: "user-1",
});

describe("RunAnalyseNode", () => {
  it("starts one session run over the session's uploads and parks the session on it", async () => {
    const deps = build();

    const result = await deps.useCase.execute(input());

    expect(result.data).toEqual({ runId: "run-1" });
    expect(deps.startSessionRun.execute).toHaveBeenCalledTimes(1);
    expect(deps.startSessionRun.execute).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: "session-1",
        flowId: "flow-1",
        flowVersionId: "version-1",
        nodeId: "node-analyse",
        userId: "user-1",
        model: "model-1",
        stages: ["extract", "adjudicate", "summary"],
        documents: [
          {
            filename: "u1.pdf",
            treePath: "u1.pdf",
            storageKey: "session/session-1/u1.pdf",
            mimeType: "application/pdf",
          },
          {
            filename: "u2.pdf",
            treePath: "u2.pdf",
            storageKey: "session/session-1/u2.pdf",
            mimeType: "application/pdf",
          },
        ],
      }),
    );
    expect(deps.getSession().pendingExecutions).toEqual({
      "run-1": {
        nodeId: "node-analyse",
        status: "pending",
        sentAt: at(40).toISOString(),
        extractionRunId: "run-1",
      },
    });
  });

  it("stamps the run with a digest of each stage's prompt", async () => {
    const deps = build();
    await deps.useCase.execute(input());

    const call = deps.startSessionRun.execute.mock.calls[0] as unknown as [
      { stagePromptDigests: Record<string, string> },
    ];
    expect(call[0].stagePromptDigests.extract).toMatch(/^[0-9a-f]{64}$/);
    expect(call[0].stagePromptDigests.adjudicate).toMatch(/^[0-9a-f]{64}$/);
  });

  it("declares a findings stage, with its own prompt digest, only when the step asks for findings", async () => {
    const deps = build();
    await deps.useCase.execute(input({ node: node({ findings: {} }) }));

    const call = deps.startSessionRun.execute.mock.calls[0] as unknown as [
      { stages: string[]; stagePromptDigests: Record<string, string> },
    ];
    expect(call[0].stages).toEqual(["extract", "adjudicate", "findings", "summary"]);
    expect(call[0].stagePromptDigests.findings).toMatch(/^[0-9a-f]{64}$/);
  });

  it("analyses only the uploads of the steps the node names", async () => {
    const deps = build({ uploads: [upload("intake-file", 2), upload("review-file", 12)] });
    const messages = [message("intake", 0), message("review", 10)];

    await deps.useCase.execute(input({ node: node({ documentSteps: ["review"] }), messages }));

    const call = deps.startSessionRun.execute.mock.calls[0] as unknown as [
      { documents: Array<{ filename: string }> },
    ];
    expect(call[0].documents.map((document) => document.filename)).toEqual(["review-file.pdf"]);
  });

  it("refuses when there is nothing to analyse, without starting a run", async () => {
    const deps = build({ uploads: [] });

    const result = await deps.useCase.execute(input());

    expect(result.error?.code).toBe("VALIDATION_FAILED");
    expect(deps.startSessionRun.execute).not.toHaveBeenCalled();
  });

  it("returns the refusal from starting the run and records nothing on the session", async () => {
    const deps = build({ startError: true });

    const result = await deps.useCase.execute(input());

    expect(result.error?.message).toBe("too big");
    expect(deps.sessions.update).not.toHaveBeenCalled();
  });

  it("does not start a second run when the step is already waiting on one", async () => {
    const waiting = session({
      pendingExecutions: {
        "run-0": {
          nodeId: "node-analyse",
          status: "pending",
          sentAt: at(1).toISOString(),
          extractionRunId: "run-0",
        },
      },
    });
    const deps = build({ current: waiting });

    const result = await deps.useCase.execute({ ...input(), session: waiting });

    expect(result.data).toEqual({ runId: "run-0" });
    expect(deps.startSessionRun.execute).not.toHaveBeenCalled();
  });

  it("cancels the run it started if the session cannot be parked on it", async () => {
    const deps = build();
    deps.sessions.update.mockResolvedValue(err(domainError("INFRA_FAILURE", "db down")) as never);

    const result = await deps.useCase.execute(input());

    expect(result.error?.code).toBe("INFRA_FAILURE");
    expect(deps.runs.updateRunStatus).toHaveBeenCalledWith("run-1", "cancelled");
  });

  it("refuses a node whose rules or fields cannot form a schema before reading any upload", async () => {
    const deps = build();

    const result = await deps.useCase.execute(input({ node: node({ rules: [] }) }));

    expect(result.error?.code).toBe("VALIDATION_FAILED");
    expect(deps.startSessionRun.execute).not.toHaveBeenCalled();
  });

  describe("a case's contributions", () => {
    const legal = {
      filename: "contract.pdf",
      treePath: "contributions/legal/s-legal/contract.pdf",
      storageKey: "uploads/s-legal/contract.pdf",
      mimeType: "application/pdf",
    };
    const documentsOf = (deps: ReturnType<typeof build>) =>
      (deps.startSessionRun.execute.mock.calls[0] as unknown as [{ documents: Array<{ treePath: string }> }])[0].documents.map(
        (document) => document.treePath,
      );

    it("analyses the contributions' documents in place of the session's own when no steps are named", async () => {
      const deps = build({ contributed: [legal] });

      await deps.useCase.execute(input({ node: node({ contributions: [{ slot: "legal" }] }) }));

      expect(documentsOf(deps)).toEqual(["contributions/legal/s-legal/contract.pdf"]);
      expect(deps.contributions.execute).toHaveBeenCalledWith({
        session: expect.objectContaining({ id: "session-1" }),
        sources: [{ slot: "legal" }],
      });
    });

    it("adds the session's own uploads from the steps the node names", async () => {
      const deps = build({ contributed: [legal], uploads: [upload("review-file", 12)] });

      await deps.useCase.execute(
        input({ node: node({ documentSteps: ["review"], contributions: [{ slot: "legal" }] }), messages: [message("review", 10)] }),
      );

      expect(documentsOf(deps)).toEqual(["review-file.pdf", "contributions/legal/s-legal/contract.pdf"]);
    });

    it("says no contribution supplied anything when every slot is missing", async () => {
      const deps = build({ contributed: [] });

      const result = await deps.useCase.execute(input({ node: node({ contributions: [{ slot: "legal" }] }) }));

      expect(result.error?.message).toContain("No contribution");
      expect(deps.startSessionRun.execute).not.toHaveBeenCalled();
    });

    it("does not look for contributions when the step names none", async () => {
      const deps = build();

      await deps.useCase.execute(input());

      expect(deps.contributions.execute).not.toHaveBeenCalled();
    });
  });
});
