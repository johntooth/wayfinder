import { describe, expect, it, vi } from "vitest";
import {
  domainError,
  err,
  ok,
  type CreateRunInput,
  type ExtractionDocument,
  type ExtractionRun,
  type ExtractionSchema,
  type FlowVersion,
  type IExtractionRunRepository,
  type IFlowVersionRepository,
  type NewExtractionDocument,
  type NewExtractionRecord,
} from "@wayfinder/domain";
import { StartSessionRun, type StartSessionRunInput } from "./start-session-run";
import type { SessionRunSupport } from "./session-run-stages";

const schema: ExtractionSchema = {
  fields: [
    {
      field: { key: "supplier_name", label: "Supplier name", type: "text", optional: false },
      instruction: "The supplier's legal name.",
      doneWhen: null,
    },
  ],
  input: { cardinality: "one_per_file", selectionCriteria: null, guidance: "" },
  output: {
    format: "xlsx",
    outputTemplate: null,
    instruction: "",
    generateSummary: false,
    summaryTemplate: null,
    contextDocs: [],
  },
};

const version = {
  id: "version-1",
  flowId: "flow-1",
  snapshot: {
    flow: { name: "Flow", description: null, icon: null, expertRole: null, contextDocs: [] },
    nodes: [{ id: "node-1", type: "conversational", name: "Analyse", colour: null, positionX: 0, positionY: 0, config: {} }],
    edges: [],
  },
} as unknown as FlowVersion;

const file = (name: string): NewExtractionDocument => ({
  filename: name,
  treePath: name,
  storageKey: `k/${name}`,
  mimeType: "application/pdf",
});

const input = (overrides: Partial<StartSessionRunInput> = {}): StartSessionRunInput => ({
  sessionId: "session-1",
  flowId: "flow-1",
  flowVersionId: "version-1",
  nodeId: "node-1",
  userId: "user-1",
  documents: [file("a.pdf"), file("b.pdf")],
  stages: ["extract", "summary"],
  model: "model-a",
  ...overrides,
});

const build = (support: Partial<SessionRunSupport> = {}, budgetOverride?: object) => {
  const created: CreateRunInput[] = [];
  const seeded: NewExtractionRecord[][] = [];
  const runs = {
    createRun: vi.fn(async (createInput: CreateRunInput) => {
      created.push(createInput);
      return ok({ id: "run-1", ...createInput } as unknown as ExtractionRun);
    }),
    addDocuments: vi.fn(async (_runId: string, documents: NewExtractionDocument[]) =>
      ok(documents.map((document, index) => ({ ...document, id: `doc-${index}`, runId: "run-1" }) as ExtractionDocument)),
    ),
    seedRecords: vi.fn(async (_runId: string, records: NewExtractionRecord[]) => {
      seeded.push(records);
      return ok([]);
    }),
    getRun: vi.fn(async () => ok({ id: "run-1", sessionId: "session-1" } as unknown as ExtractionRun)),
  } as unknown as IExtractionRunRepository;
  const flowVersions = { getById: vi.fn(async () => ok(version)) } as unknown as IFlowVersionRepository;
  const resolveSchema = vi.fn(() => ok(schema));
  const useCase = new StartSessionRun(
    runs,
    flowVersions,
    { resolveSchema, ...support },
    {
      resolvePromptBudget: async () =>
        (budgetOverride as never) ?? { contextBudgetChars: 400_000, maxPromptTokens: 30_000, contextWindowTokens: 1_000_000 },
    },
  );
  return { useCase, runs, created, seeded, resolveSchema };
};

describe("StartSessionRun", () => {
  it("creates a run pinned to the version and node, with its stages and model stamp", async () => {
    const { useCase, created } = build();

    const result = await useCase.execute(input());

    expect(result.error).toBeUndefined();
    expect(created[0]).toMatchObject({
      flowId: "flow-1",
      flowVersionId: "version-1",
      initiatedByUserId: "user-1",
      mode: "full",
      previewBoundary: 0,
      sessionId: "session-1",
      nodeId: "node-1",
      modelStamp: { model: "model-a" },
    });
    expect(created[0]?.stages?.map((stage) => stage.name)).toEqual(["extract", "summary"]);
  });

  it("adds the documents and seeds one record per document", async () => {
    const { useCase, seeded } = build();

    await useCase.execute(input());

    expect(seeded[0]).toEqual([
      { ordinal: 0, label: "a.pdf", sourceDocumentIds: ["doc-0"] },
      { ordinal: 1, label: "b.pdf", sourceDocumentIds: ["doc-1"] },
    ]);
  });

  it("always declares extract, even when the caller leaves it out", async () => {
    const { useCase, created } = build();

    await useCase.execute(input({ stages: ["summary"] }));

    expect(created[0]?.stages?.map((stage) => stage.name)).toEqual(["extract", "summary"]);
  });

  it("refuses a session that is not pinned to a flow version", async () => {
    const { useCase, runs } = build();

    const result = await useCase.execute(input({ flowVersionId: null }));

    expect(result.error?.code).toBe("VALIDATION_FAILED");
    expect(runs.createRun).not.toHaveBeenCalled();
  });

  it("refuses an empty document set before creating anything", async () => {
    const { useCase, runs } = build();

    const result = await useCase.execute(input({ documents: [] }));

    expect(result.error?.code).toBe("VALIDATION_FAILED");
    expect(runs.createRun).not.toHaveBeenCalled();
  });

  it("refuses a declared stage the engine has no handler for", async () => {
    const { useCase, runs } = build();

    const result = await useCase.execute(input({ stages: ["extract", "adjudicate", "summary"] }));

    expect(result.error?.code).toBe("VALIDATION_FAILED");
    expect(result.error?.message).toContain("adjudicate");
    expect(runs.createRun).not.toHaveBeenCalled();
  });

  it("accepts a stage that has a handler", async () => {
    const adjudicate = { run: async () => ok({ done: 1, failed: 0, skipped: 0 }), estimateCalls: () => 1 };
    const { useCase } = build({ stageHandlers: { adjudicate } });

    const result = await useCase.execute(input({ stages: ["extract", "adjudicate", "summary"] }));

    expect(result.error).toBeUndefined();
  });

  it("refuses when the node's schema cannot be resolved", async () => {
    const { useCase, resolveSchema, runs } = build();
    resolveSchema.mockReturnValue(err(domainError("VALIDATION_FAILED", "No fields configured.")) as never);

    const result = await useCase.execute(input());

    expect(result.error?.message).toContain("No fields configured.");
    expect(runs.createRun).not.toHaveBeenCalled();
  });

  it("refuses a run whose instructions leave no room for any document text", async () => {
    const { useCase, runs } = build({}, { contextBudgetChars: 400_000, maxPromptTokens: 10, contextWindowTokens: 1_000_000 });

    const result = await useCase.execute(input());

    expect(result.error?.code).toBe("VALIDATION_FAILED");
    expect(runs.createRun).not.toHaveBeenCalled();
  });
});
