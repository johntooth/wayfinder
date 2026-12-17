import { describe, expect, it, vi } from "vitest";
import {
  domainError,
  err,
  ok,
  type AnalyseNodeConfig,
  type ExtractionDocument,
  type ExtractionFieldResult,
  type ExtractionRecord,
  type ExtractionRun,
  type StageReceipt,
} from "@wayfinder/domain";
import { digestOf, sha256Hex } from "../../services/digest";
import { AdjudicateRun } from "./adjudicate-run";

const config: AnalyseNodeConfig = {
  fields: [{ label: "Supplier", annotation: "Supplier (text)", instruction: "Legal name.", doneWhen: null }],
  rules: [
    { id: "has_insurance", description: "Holds insurance.", severity: "high" },
    { id: "has_abn", description: "States an ABN.", severity: "low" },
  ],
  instruction: "Read the tender.",
};

const run: ExtractionRun = {
  id: "run-1",
  flowId: "flow-1",
  flowVersionId: "version-1",
  initiatedByUserId: "user-1",
  mode: "full",
  status: "running",
  previewBoundary: 0,
  totalCount: 2,
  doneCount: 2,
  failedCount: 0,
  unreadableCount: 0,
  costUsd: 0,
  sessionId: "session-1",
  nodeId: "node-1",
  modelStamp: { model: "model-1", stagePromptDigests: {} },
};

const document = (id: string, status: ExtractionDocument["status"] = "complete"): ExtractionDocument => ({
  id,
  runId: "run-1",
  recordId: `rec-${id}`,
  filename: `${id}.pdf`,
  treePath: `${id}.pdf`,
  storageKey: `key-${id}`,
  mimeType: "application/pdf",
  status,
  attempts: 1,
  error: null,
});

const extracted: ExtractionFieldResult = {
  key: "supplier",
  value: "Acme Ltd",
  confidence: 0.9,
  rationale: "cover",
};

const record = (documentId: string, fields: ExtractionFieldResult[] = [extracted]): ExtractionRecord => ({
  id: `rec-${documentId}`,
  label: `${documentId}.pdf`,
  fields,
  sourceDocumentIds: [documentId],
});

const DOCUMENT_TEXT = "Acme Ltd. Insured to £5m. ABN 12 345 678 901.";

interface Options {
  documents?: ExtractionDocument[];
  records?: ExtractionRecord[];
  reply?: Record<string, unknown>;
  receipt?: StageReceipt | null;
  priorRecords?: ExtractionRecord[];
  textFor?: (documentId: string) => string;
}

const verdictReply = {
  has_insurance: {
    verdict: "pass",
    confidence: 90,
    rationale: "Cover stated.",
    sourceRef: { locator: "page 1", quote: "Insured to £5m" },
  },
  has_abn: { verdict: "fail", confidence: 80, rationale: "No ABN." },
};

const build = (options: Options & { maxPromptTokens?: number } = {}) => {
  const documents = options.documents ?? [document("d1")];
  const records = options.records ?? documents.map((item) => record(item.id));
  const saved = new Map<string, ExtractionFieldResult[]>();
  const runs = {
    listDocuments: vi.fn(async () => ok(documents)),
    listRecords: vi.fn(async (runId: string) => ok(runId === "run-1" ? records : (options.priorRecords ?? []))),
    saveRecordFields: vi.fn(async (recordId: string, fields: ExtractionFieldResult[]) => {
      saved.set(recordId, fields);
      return ok(undefined);
    }),
  };
  const flowVersions = {
    getById: vi.fn(async () =>
      ok({ snapshot: { nodes: [{ id: "node-1", type: "analyse", name: "Analyse", config }] } }),
    ),
  };
  const storage = {
    get: vi.fn(async (key: string) => ok(Buffer.from(key.replace("key-", "")))),
  };
  const extractor = {
    extract: vi.fn(async ({ buffer }: { buffer: Buffer }) =>
      ok(options.textFor ? options.textFor(buffer.toString()) : DOCUMENT_TEXT),
    ),
  };
  const model = {
    generateObject: vi.fn(async () => ok({ object: options.reply ?? verdictReply, usage: {} })),
  };
  const recorded: unknown[] = [];
  const receipts = {
    findMatching: vi.fn(async () => ok(options.receipt ?? null)),
    record: vi.fn(async (receipt: unknown) => {
      recorded.push(receipt);
      return ok(receipt as StageReceipt);
    }),
  };
  const useCase = new AdjudicateRun(
    runs as never,
    flowVersions as never,
    storage as never,
    extractor as never,
    model as never,
    receipts as never,
    { resolvePromptBudget: async () => ({ contextBudgetChars: 400_000, maxPromptTokens: options.maxPromptTokens ?? 100_000, contextWindowTokens: 1_000_000 }) },
  );
  return { useCase, runs, model, receipts, recorded, saved, storage, extractor };
};

describe("AdjudicateRun", () => {
  it("writes one verdict per rule onto each document's record, beside the extracted fields", async () => {
    const deps = build({ documents: [document("d1"), document("d2")] });

    const result = await deps.useCase.handle(run);

    expect(result.data).toEqual({ done: 2, failed: 0, skipped: 0 });
    const fields = deps.saved.get("rec-d1")!;
    expect(fields.map((field) => field.key)).toEqual(["supplier", "has_insurance", "has_abn"]);
    expect(deps.saved.get("rec-d2")!.map((field) => field.key)).toEqual(["supplier", "has_insurance", "has_abn"]);
  });

  it("anchors a verdict's quote against the document text and labels the check", async () => {
    const deps = build();
    await deps.useCase.handle(run);

    const insurance = deps.saved.get("rec-d1")!.find((field) => field.key === "has_insurance")!;
    const start = DOCUMENT_TEXT.indexOf("Insured to £5m");
    expect(insurance).toMatchObject({ value: "pass", confidence: 0.9, rationale: "Cover stated." });
    expect(insurance.sourceRef).toMatchObject({
      documentId: "d1",
      check: "holds",
      anchorLevel: "span",
      start,
      end: start + "Insured to £5m".length,
    });
  });

  it("labels a quote that is not in the document as failed, and keeps the verdict", async () => {
    const deps = build({
      reply: {
        ...verdictReply,
        has_insurance: { ...verdictReply.has_insurance, sourceRef: { locator: "page 1", quote: "Insured to £50m" } },
      },
    });
    await deps.useCase.handle(run);

    const insurance = deps.saved.get("rec-d1")!.find((field) => field.key === "has_insurance")!;
    expect(insurance.value).toBe("pass");
    expect(insurance.sourceRef?.check).toBe("fails");
  });

  it("gives a verdict with no cited passage an explicit unchecked label rather than no evidence", async () => {
    const deps = build();
    await deps.useCase.handle(run);

    const abn = deps.saved.get("rec-d1")!.find((field) => field.key === "has_abn")!;
    expect(abn.sourceRef).toMatchObject({ documentId: "d1", check: "unchecked" });
  });

  it("replaces verdicts already on the record rather than adding a second set", async () => {
    const stale: ExtractionFieldResult = { key: "has_abn", value: "pass", confidence: 0.5, rationale: "old" };
    const deps = build({ records: [record("d1", [extracted, stale])] });

    await deps.useCase.handle(run);

    const fields = deps.saved.get("rec-d1")!;
    expect(fields.filter((field) => field.key === "has_abn")).toHaveLength(1);
    expect(fields.find((field) => field.key === "has_abn")!.value).toBe("fail");
  });

  it("does not judge a document that never produced a record, and does not count it", async () => {
    const deps = build({ documents: [document("d1"), document("d2", "unreadable")], records: [record("d1")] });

    const result = await deps.useCase.handle(run);

    expect(result.data).toEqual({ done: 1, failed: 0, skipped: 0 });
    expect(deps.model.generateObject).toHaveBeenCalledTimes(1);
  });

  it("counts a document whose model reply names an unknown verdict as failed and writes nothing for it", async () => {
    const deps = build({ reply: { ...verdictReply, has_abn: { verdict: "maybe", confidence: 50, rationale: "?" } } });

    const result = await deps.useCase.handle(run);

    expect(result.data).toEqual({ done: 0, failed: 1, skipped: 0 });
    expect(deps.saved.size).toBe(0);
  });

  it("counts a document the model cannot be asked about as failed and carries on with the rest", async () => {
    const deps = build({ documents: [document("d1"), document("d2")] });
    deps.model.generateObject.mockResolvedValueOnce(err(domainError("INFRA_FAILURE", "model down")) as never);

    const result = await deps.useCase.handle(run);

    expect(result.data).toEqual({ done: 1, failed: 1, skipped: 0 });
  });

  it("counts an unreadable document the same way", async () => {
    const deps = build({ textFor: () => "   " });

    const result = await deps.useCase.handle(run);

    expect(result.data).toEqual({ done: 0, failed: 1, skipped: 0 });
  });

  it("counts a document too large to judge whole as failed rather than judging part of it", async () => {
    const deps = build({ maxPromptTokens: 200 });

    const result = await deps.useCase.handle(run);

    expect(result.data).toEqual({ done: 0, failed: 1, skipped: 0 });
    expect(deps.model.generateObject).not.toHaveBeenCalled();
  });

  it("records a receipt for each document it judged", async () => {
    const deps = build();
    await deps.useCase.handle(run);

    expect(deps.recorded).toEqual([
      expect.objectContaining({
        runId: "run-1",
        documentId: "d1",
        stage: "adjudicate",
        sourceSha256: await sha256Hex(Buffer.from("d1")),
        model: "model-1",
      }),
    ]);
  });

  it("reuses an earlier run's verdicts when the document, rules and model are unchanged, and asks the model nothing", async () => {
    const earlierVerdicts: ExtractionFieldResult[] = [
      { key: "has_insurance", value: "pass", confidence: 0.95, rationale: "earlier" },
      { key: "has_abn", value: "pass", confidence: 0.95, rationale: "earlier" },
    ];
    const receipt: StageReceipt = {
      id: "receipt-1",
      runId: "run-0",
      documentId: "old-d1",
      stage: "adjudicate",
      sourceSha256: await sha256Hex(Buffer.from("d1")),
      stageConfigDigest: await digestOf({ rules: config.rules, instruction: "Read the tender." }),
      model: "model-1",
      outputDigest: null,
      createdAt: new Date(),
    };
    const deps = build({
      receipt,
      priorRecords: [{ id: "old-rec", label: "d1.pdf", fields: [extracted, ...earlierVerdicts], sourceDocumentIds: ["old-d1"] }],
    });

    const result = await deps.useCase.handle(run);

    expect(result.data).toEqual({ done: 0, failed: 0, skipped: 1 });
    expect(deps.model.generateObject).not.toHaveBeenCalled();
    expect(deps.saved.get("rec-d1")!.find((field) => field.key === "has_abn")!.rationale).toBe("earlier");
  });

  it("asks for a receipt under the rules' digest, so a changed rule is not served an old verdict", async () => {
    const deps = build();
    await deps.useCase.handle(run);

    const key = deps.receipts.findMatching.mock.calls[0]![0] as { stageConfigDigest: string; stage: string };
    expect(key.stage).toBe("adjudicate");
    expect(key.stageConfigDigest).toBe(await digestOf({ rules: config.rules, instruction: "Read the tender." }));
  });

  it("falls through to the model when the matching receipt's earlier record cannot be found", async () => {
    const receipt: StageReceipt = {
      id: "receipt-1",
      runId: "run-0",
      documentId: "old-d1",
      stage: "adjudicate",
      sourceSha256: "x",
      stageConfigDigest: "x",
      model: "model-1",
      outputDigest: null,
      createdAt: new Date(),
    };
    const deps = build({ receipt, priorRecords: [] });

    const result = await deps.useCase.handle(run);

    expect(result.data).toEqual({ done: 1, failed: 0, skipped: 0 });
  });

  it("refuses a run whose pinned step has no rules", async () => {
    const deps = build();
    deps.runs.listRecords.mockClear();
    (deps as never as { useCase: { handle: unknown } }).useCase = new AdjudicateRun(
      deps.runs as never,
      { getById: async () => ok({ snapshot: { nodes: [{ id: "node-1", type: "analyse", name: "A", config: { rules: [] } }] } }) } as never,
      deps.storage as never,
      deps.extractor as never,
      deps.model as never,
      deps.receipts as never,
      { resolvePromptBudget: async () => ({ contextBudgetChars: 1, maxPromptTokens: 1, contextWindowTokens: 1 }) },
    );

    const result = await deps.useCase.handle(run);

    expect(result.error?.code).toBe("VALIDATION_FAILED");
  });
});
