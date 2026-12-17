import { describe, expect, it, vi } from "vitest";
import {
  declareRunStages,
  domainError,
  err,
  ok,
  type ExtractionDocument,
  type ExtractionRun,
  type ExtractionSchema,
  type FlowVersion,
  type IExtractionRunRepository,
  type IFlowVersionRepository,
  type RunStage,
  type RunStatus,
  type RunStatusCounts,
  type Result,
  type StageCounts,
} from "@wayfinder/domain";
import { AdvanceBatchRuns } from "./advance-batch-runs";
import type { ProcessExtractionTask, ProcessExtractionTaskInput } from "./process-extraction-task";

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

const document = (id: string): ExtractionDocument => ({
  id,
  runId: "run-1",
  recordId: `record-${id}`,
  filename: `${id}.pdf`,
  treePath: `${id}.pdf`,
  storageKey: id,
  mimeType: "application/pdf",
  status: "extracting",
  attempts: 1,
  error: null,
});

const version = {
  id: "version-1",
  flowId: "flow-1",
  snapshot: {
    flow: { name: "Flow", description: null, icon: null, expertRole: null, contextDocs: [] },
    nodes: [
      { id: "node-1", type: "conversational", name: "Analyse", colour: null, positionX: 0, positionY: 0, config: { marker: "analyse-config" } },
    ],
    edges: [],
  },
} as unknown as FlowVersion;

interface Setup {
  documents: ExtractionDocument[];
  failIds?: string[];
  skipIds?: string[];
  stages?: RunStage[];
  withSessionSupport?: boolean;
  handlers?: Parameters<typeof makeEngine>[0]["handlers"];
  summary?: () => Promise<Result<StageCounts>>;
}

const makeEngine = (setup: Setup) => {
  const run: ExtractionRun = {
    id: "run-1",
    flowId: "flow-1",
    flowVersionId: "version-1",
    initiatedByUserId: "user-1",
    mode: "full",
    status: "running",
    previewBoundary: 0,
    totalCount: setup.documents.length,
    doneCount: 0,
    failedCount: 0,
    unreadableCount: 0,
    costUsd: 0,
    sessionId: "session-1",
    nodeId: "node-1",
    stages: setup.stages ?? declareRunStages(["extract", "summary"]),
    modelStamp: { model: "model-a", stagePromptDigests: {} },
  };
  let queue = [...setup.documents];
  const claimPendingDocuments = vi.fn(async (_runId: string, limit: number) => {
    const claimed = queue.slice(0, limit);
    queue = queue.slice(limit);
    return ok(claimed);
  });
  const recordedStages: RunStage[][] = [];
  const statuses: RunStatus[] = [];
  const runs = {
    getRun: vi.fn(async () => ok({ ...run })),
    updateRunStatus: vi.fn(async (_id: string, status: RunStatus) => {
      run.status = status;
      statuses.push(status);
      return ok(undefined);
    }),
    recordStages: vi.fn(async (_id: string, stages: RunStage[]) => {
      run.stages = stages;
      recordedStages.push(stages);
      return ok(undefined);
    }),
    claimPendingDocuments,
    countByStatus: vi.fn(async () =>
      ok<RunStatusCounts>({
        pending: queue.length,
        extracting: 0,
        complete: run.doneCount,
        failed: run.failedCount,
        unreadable: run.unreadableCount,
      }),
    ),
  } as unknown as IExtractionRunRepository;
  const processInputs: ProcessExtractionTaskInput[] = [];
  const processTask = {
    processDocument: vi.fn(async (input: ProcessExtractionTaskInput) => {
      processInputs.push(input);
      if (setup.failIds?.includes(input.document.id)) run.failedCount += 1;
      else run.doneCount += 1;
      return ok({ run: { ...run }, skipped: setup.skipIds?.includes(input.document.id) ?? false });
    }),
    execute: vi.fn(),
  } as unknown as ProcessExtractionTask;
  const flowVersions = { getById: vi.fn(async () => ok(version)) } as unknown as IFlowVersionRepository;
  const resolveSchema = vi.fn(() => ok(schema));
  const engine = new AdvanceBatchRuns(
    runs,
    flowVersions,
    processTask,
    {},
    undefined,
    setup.withSessionSupport === false ? undefined : { resolveSchema, stageHandlers: setup.handlers, summary: setup.summary },
  );
  return { engine, run, runs, processInputs, resolveSchema, recordedStages, statuses, claimPendingDocuments };
};

const stage = (stages: RunStage[] | undefined, name: string): RunStage =>
  stages!.find((candidate) => candidate.name === name)!;

describe("AdvanceBatchRuns on a session run", () => {
  it("reads its schema from the analyse node in the pinned version's snapshot", async () => {
    const { engine, resolveSchema, processInputs } = makeEngine({ documents: [document("a")] });

    await engine.advanceOne("run-1");

    expect(resolveSchema).toHaveBeenCalledWith(expect.objectContaining({ id: "node-1", config: { marker: "analyse-config" } }));
    expect(processInputs[0]?.schema).toEqual(schema);
  });

  it("gives each document the run's model and a digest of the extract config", async () => {
    const { engine, processInputs } = makeEngine({ documents: [document("a"), document("b")] });

    await engine.advanceOne("run-1");

    expect(processInputs[0]?.sessionRun?.model).toBe("model-a");
    expect(processInputs[0]?.sessionRun?.stageConfigDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(processInputs[1]?.sessionRun).toEqual(processInputs[0]?.sessionRun);
  });

  it("changes the config digest when the extract config changes", async () => {
    const first = makeEngine({ documents: [document("a")] });
    await first.engine.advanceOne("run-1");

    const second = makeEngine({ documents: [document("a")] });
    second.resolveSchema.mockReturnValue(
      ok({ ...schema, input: { ...schema.input, guidance: "Read even more closely." } }),
    );
    await second.engine.advanceOne("run-1");

    expect(second.processInputs[0]?.sessionRun?.stageConfigDigest).not.toBe(
      first.processInputs[0]?.sessionRun?.stageConfigDigest,
    );
  });

  it("runs extract and then summary, and settles the run complete", async () => {
    const { engine, run, statuses } = makeEngine({ documents: [document("a"), document("b")] });

    await engine.advanceOne("run-1");

    expect(stage(run.stages, "extract")).toMatchObject({ status: "done", unitsDone: 2, unitsFailed: 0 });
    expect(stage(run.stages, "summary").status).toBe("done");
    expect(statuses).toEqual(["complete"]);
  });

  it("does not stop summary when a document failed, and says what it ran after", async () => {
    const { engine, run, statuses } = makeEngine({
      documents: [document("a"), document("b")],
      failIds: ["b"],
    });

    await engine.advanceOne("run-1");

    expect(stage(run.stages, "extract")).toMatchObject({ status: "failed", unitsDone: 1, unitsFailed: 1 });
    expect(stage(run.stages, "summary")).toMatchObject({ status: "done", ranAfterFailed: ["extract"] });
    expect(statuses).toEqual(["partial"]);
  });

  it("counts a skipped unit on the extract stage", async () => {
    const { engine, run } = makeEngine({
      documents: [document("a"), document("b")],
      skipIds: ["a"],
    });

    await engine.advanceOne("run-1");

    expect(stage(run.stages, "extract").unitsSkipped).toBe(1);
  });

  it("runs a wired adjudicate stage between extract and summary", async () => {
    const order: string[] = [];
    const adjudicate = vi.fn(async () => {
      order.push("adjudicate");
      return ok({ done: 2, failed: 0, skipped: 0 });
    });
    const { engine, run, recordedStages } = makeEngine({
      documents: [document("a")],
      stages: declareRunStages(["extract", "adjudicate", "summary"]),
      handlers: { adjudicate: { run: adjudicate, estimateCalls: () => 1 } },
    });

    await engine.advanceOne("run-1");

    expect(adjudicate).toHaveBeenCalledTimes(1);
    expect(stage(run.stages, "adjudicate")).toMatchObject({ status: "done", unitsDone: 2 });
    const summaryStarted = recordedStages.findIndex((stages) => stage(stages, "summary").status === "running");
    const adjudicateDone = recordedStages.findIndex((stages) => stage(stages, "adjudicate").status === "done");
    expect(adjudicateDone).toBeLessThan(summaryStarted);
  });

  it("runs a wired summary handler as the summary stage's work", async () => {
    const summary = vi.fn(async () => ok({ done: 1, failed: 0, skipped: 0 }));
    const { engine, run } = makeEngine({ documents: [document("a")], summary });

    await engine.advanceOne("run-1");

    expect(summary).toHaveBeenCalledTimes(1);
    expect(stage(run.stages, "summary").status).toBe("done");
  });

  it("labels the summary stage failed when its handler errors, and still settles the run", async () => {
    const summary = vi.fn(async () => err(domainError("INFRASTRUCTURE_ERROR", "bucket down")));
    const { engine, run } = makeEngine({ documents: [document("a")], summary });

    await engine.advanceOne("run-1");

    expect(stage(run.stages, "summary").status).toBe("failed");
    expect(run.status).not.toBe("running");
  });

  it("labels a stage failed when its handler errors and still runs the next one", async () => {
    const adjudicate = vi.fn(async () => err(domainError("AI_PROVIDER_FAILED", "model down")));
    const { engine, run } = makeEngine({
      documents: [document("a")],
      stages: declareRunStages(["extract", "adjudicate", "summary"]),
      handlers: { adjudicate: { run: adjudicate, estimateCalls: () => 1 } },
    });

    await engine.advanceOne("run-1");

    expect(stage(run.stages, "adjudicate").status).toBe("failed");
    expect(stage(run.stages, "summary")).toMatchObject({ status: "done", ranAfterFailed: ["adjudicate"] });
  });

  it("does not repeat a finished stage on a later tick", async () => {
    const adjudicate = vi.fn(async () => ok({ done: 1, failed: 0, skipped: 0 }));
    const { engine, run } = makeEngine({
      documents: [document("a")],
      stages: declareRunStages(["extract", "adjudicate", "summary"]),
      handlers: { adjudicate: { run: adjudicate, estimateCalls: () => 1 } },
    });

    await engine.advanceOne("run-1");
    run.status = "running";
    await engine.advanceOne("run-1");

    expect(adjudicate).toHaveBeenCalledTimes(1);
  });

  it("leaves a session run alone where session runs are not wired", async () => {
    const { engine, claimPendingDocuments } = makeEngine({
      documents: [document("a")],
      withSessionSupport: false,
    });

    const result = await engine.advanceOne("run-1");

    expect(result.error).toBeUndefined();
    expect(claimPendingDocuments).not.toHaveBeenCalled();
  });
});
