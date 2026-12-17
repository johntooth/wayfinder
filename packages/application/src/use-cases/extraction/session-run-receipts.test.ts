import { describe, expect, it, vi } from "vitest";
import {
  ok,
  type ExtractionDocument,
  type ExtractionFieldResult,
  type ExtractionRecord,
  type ExtractionRun,
  type ExtractionSchema,
  type IDocumentExtractor,
  type IExtractionRunRepository,
  type ILanguageModel,
  type IObjectStorage,
  type IStageReceiptRepository,
  type NewStageReceipt,
  type StageReceipt,
  type StageReceiptKey,
} from "@wayfinder/domain";
import { sha256Hex } from "../../services/digest";
import { ProcessExtractionTask } from "./process-extraction-task";

const schema: ExtractionSchema = {
  fields: [
    {
      field: { key: "supplier_name", label: "Supplier name", type: "text", optional: false },
      instruction: "The supplier's legal name.",
      doneWhen: null,
    },
  ],
  input: { cardinality: "one_per_file", selectionCriteria: null, guidance: "Read closely." },
  output: {
    format: "xlsx",
    outputTemplate: null,
    instruction: "",
    generateSummary: false,
    summaryTemplate: null,
    contextDocs: [],
  },
};

const run: ExtractionRun = {
  id: "run-2",
  flowId: "flow-1",
  flowVersionId: "version-1",
  initiatedByUserId: "user-1",
  mode: "full",
  status: "running",
  previewBoundary: 0,
  totalCount: 1,
  doneCount: 0,
  failedCount: 0,
  unreadableCount: 0,
  costUsd: 0,
  sessionId: "session-1",
  nodeId: "node-1",
};

const document = (id: string, recordId: string | null): ExtractionDocument => ({
  id,
  runId: "run-2",
  recordId,
  filename: "contract.pdf",
  treePath: "contract.pdf",
  storageKey: "key",
  mimeType: "application/pdf",
  status: "extracting",
  attempts: 1,
  error: null,
});

const priorField: ExtractionFieldResult = {
  key: "supplier_name",
  value: "Acme Ltd",
  confidence: 0.9,
  rationale: "cover page",
};

const BYTES = Buffer.from("the same contract bytes");

const build = (options: { receipt?: StageReceipt | null; priorRecord?: ExtractionRecord | null } = {}) => {
  const saved: ExtractionFieldResult[][] = [];
  const settled: string[] = [];
  const recorded: NewStageReceipt[] = [];
  const generateObject = vi.fn().mockResolvedValue(
    ok({
      object: { supplier_name: { value: "Fresh Co", confidence: 90, rationale: "read" } },
      usage: { promptTokens: 0, completionTokens: 0, systemTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
      provider: "anthropic",
      model: "m",
    }),
  );
  const runs = {
    getRecord: vi.fn(async (recordId: string) =>
      ok(
        recordId === "record-new"
          ? ({ id: "record-new", label: "r", fields: [], sourceDocumentIds: ["doc-new"] } as ExtractionRecord)
          : (options.priorRecord ?? null),
      ),
    ),
    getDocument: vi.fn(async (documentId: string) =>
      ok(documentId === "doc-old" ? document("doc-old", "record-old") : null),
    ),
    saveRecordFields: vi.fn(async (_recordId: string, fields: ExtractionFieldResult[]) => {
      saved.push(fields);
      return ok(undefined);
    }),
    settleDocument: vi.fn(async (documentId: string) => {
      settled.push(documentId);
      return ok(run);
    }),
  } as unknown as IExtractionRunRepository;
  const receipts = {
    findMatching: vi.fn(async (_key: StageReceiptKey) => ok(options.receipt ?? null)),
    record: vi.fn(async (input: NewStageReceipt) => {
      recorded.push(input);
      return ok({ ...input, id: "r", createdAt: new Date() } as StageReceipt);
    }),
    listByRun: vi.fn(),
  } as unknown as IStageReceiptRepository;
  const storage = { get: vi.fn(async () => ok(BYTES)) } as unknown as IObjectStorage;
  const extractor = { extract: vi.fn(async () => ok("Supplier: Fresh Co")) } as unknown as IDocumentExtractor;
  const languageModel = { generateObject } as unknown as ILanguageModel;
  const task = new ProcessExtractionTask(runs, storage, extractor, languageModel, {}, receipts);
  return { task, generateObject, saved, settled, recorded, receipts };
};

const sessionRun = { stageConfigDigest: "cfg-1", model: "model-a" };

describe("ProcessExtractionTask on a session run", () => {
  it("records a receipt keyed on the document's content hash after extracting", async () => {
    const { task, recorded, generateObject } = build();

    const result = await task.processDocument({ document: document("doc-new", "record-new"), schema, sessionRun });

    expect(result.data?.skipped).toBe(false);
    expect(generateObject).toHaveBeenCalled();
    expect(recorded).toEqual([
      expect.objectContaining({
        runId: "run-2",
        documentId: "doc-new",
        stage: "extract",
        sourceSha256: await sha256Hex(BYTES),
        stageConfigDigest: "cfg-1",
        model: "model-a",
      }),
    ]);
  });

  it("skips a unit whose receipt matches and carries the earlier output over", async () => {
    const receipt = {
      id: "r1",
      runId: "run-1",
      documentId: "doc-old",
      stage: "extract",
      sourceSha256: await sha256Hex(BYTES),
      stageConfigDigest: "cfg-1",
      model: "model-a",
      outputDigest: "o",
      createdAt: new Date(),
    } as StageReceipt;
    const priorRecord = { id: "record-old", label: "r", fields: [priorField], sourceDocumentIds: ["doc-old"] };
    const { task, generateObject, saved, settled } = build({ receipt, priorRecord });

    const result = await task.processDocument({ document: document("doc-new", "record-new"), schema, sessionRun });

    expect(result.data?.skipped).toBe(true);
    expect(generateObject).not.toHaveBeenCalled();
    expect(saved[0]?.[0]?.value).toBe("Acme Ltd");
    expect(settled).toEqual(["doc-new"]);
  });

  it("points carried-over evidence at this run's document, not the earlier one", async () => {
    const receipt = {
      id: "r1",
      runId: "run-1",
      documentId: "doc-old",
      stage: "extract",
      sourceSha256: await sha256Hex(BYTES),
      stageConfigDigest: "cfg-1",
      model: "model-a",
      outputDigest: "o",
      createdAt: new Date(),
    } as StageReceipt;
    const citedField: ExtractionFieldResult = {
      ...priorField,
      sourceRef: { documentId: "doc-old", locator: "p1", quote: "Acme Ltd", anchorLevel: "span", start: 4, end: 12, check: "holds" },
    };
    const priorRecord = { id: "record-old", label: "r", fields: [citedField], sourceDocumentIds: ["doc-old"] };
    const { task, saved } = build({ receipt, priorRecord });

    await task.processDocument({ document: document("doc-new", "record-new"), schema, sessionRun });

    expect(saved[0]?.[0]?.sourceRef).toEqual({ ...citedField.sourceRef, documentId: "doc-new" });
  });

  it("extracts normally when the matching receipt's earlier output is gone", async () => {
    const receipt = {
      id: "r1",
      runId: "run-1",
      documentId: "doc-old",
      stage: "extract",
      sourceSha256: "x",
      stageConfigDigest: "cfg-1",
      model: "model-a",
      outputDigest: null,
      createdAt: new Date(),
    } as StageReceipt;
    const { task, generateObject } = build({ receipt, priorRecord: null });

    const result = await task.processDocument({ document: document("doc-new", "record-new"), schema, sessionRun });

    expect(result.data?.skipped).toBe(false);
    expect(generateObject).toHaveBeenCalled();
  });

  it("asks for a receipt under the run's own config digest and model", async () => {
    const { task, receipts } = build();

    await task.processDocument({
      document: document("doc-new", "record-new"),
      schema,
      sessionRun: { stageConfigDigest: "cfg-9", model: "model-z" },
    });

    expect(receipts.findMatching).toHaveBeenCalledWith(
      expect.objectContaining({ stage: "extract", stageConfigDigest: "cfg-9", model: "model-z" }),
    );
  });

  it("never reads or writes receipts for a standalone run", async () => {
    const { task, receipts, recorded } = build();

    const result = await task.processDocument({ document: document("doc-new", "record-new"), schema });

    expect(result.data?.skipped).toBe(false);
    expect(receipts.findMatching).not.toHaveBeenCalled();
    expect(recorded).toEqual([]);
  });

  it("keeps the standalone execute() contract of returning the run", async () => {
    const { task } = build();

    const result = await task.execute({ document: document("doc-new", "record-new"), schema });

    expect(result.data?.id).toBe("run-2");
  });
});
