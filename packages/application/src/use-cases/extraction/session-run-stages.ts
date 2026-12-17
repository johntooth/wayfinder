import {
  beginStage,
  countSkippedUnit,
  domainError,
  err,
  finishStage,
  ok,
  RUN_STAGE_ORDER,
  settledRunStatus,
  type ExtractionRun,
  type ExtractionSchema,
  type FlowSnapshotNode,
  type IExtractionRunRepository,
  type IFlowVersionRepository,
  type Result,
  type RunStage,
  type RunStageName,
  type StageCounts,
} from "@wayfinder/domain";
import { digestOf } from "../../services/digest";
import type { SessionRunContext } from "./process-extraction-task";

// Reads a session run's extraction schema out of the node it serves. The node's
// config is the schema (ADR-072 §2); how a node type maps to one is the node's
// own business, so the engine is handed the mapping rather than knowing it.
export type SessionRunSchemaResolver = (node: FlowSnapshotNode) => Result<ExtractionSchema>;

// Does the work of one later stage over a run whose documents are all extracted.
export type StageHandler = (run: ExtractionRun) => Promise<Result<StageCounts>>;

// A stage beyond extract and summary: the work, and how many model calls it
// makes for a document set, so the estimate can never leave it out (ADR-072 §6).
export interface StageDefinition {
  run: StageHandler;
  estimateCalls: (documentCount: number) => number;
}

export interface SessionRunSupport {
  resolveSchema: SessionRunSchemaResolver;
  // Stages beyond the built-in extract and summary, supplied by the threads that
  // introduce them. A declared stage with no handler is refused when the run is
  // started, never left pending.
  // What the summary stage does for this kind of step, in place of settling the
  // run alone: the analyse step writes its evidence table here.
  summary?: StageHandler;
  stageHandlers?: Partial<Record<Exclude<RunStageName, "extract" | "summary">, StageDefinition>>;
}

export interface LoadedSessionSchema {
  schema: ExtractionSchema;
  context: SessionRunContext;
}

// Without a handler of its own, the summary stage only settles the run's
// completeness: it is the one unit of work that always has the run it summarises.
const summaryHandler: StageHandler = async () => ok({ done: 1, failed: 0, skipped: 0 });

const stageNamed = (stages: RunStage[], name: RunStageName): RunStage | undefined =>
  stages.find((stage) => stage.name === name);

export class SessionRunStages {
  constructor(
    private readonly runs: IExtractionRunRepository,
    private readonly flowVersions: IFlowVersionRepository,
    private readonly support: SessionRunSupport,
  ) {}

  async load(run: ExtractionRun): Promise<Result<LoadedSessionSchema>> {
    if (run.flowVersionId === null || run.nodeId == null) {
      return err(domainError("VALIDATION_FAILED", "This session run has no version or step to read a schema from."));
    }
    return this.loadFor(run.flowVersionId, run.nodeId, run.modelStamp?.model ?? "");
  }

  // Shared with the start path, so a run is refused for the same reasons the
  // engine would later fail it for, before anything is created.
  async loadFor(
    flowVersionId: string,
    nodeId: string,
    model: string,
  ): Promise<Result<LoadedSessionSchema>> {
    const version = await this.flowVersions.getById(flowVersionId);
    if (version.error) return version;
    const node = version.data?.snapshot.nodes.find((candidate) => candidate.id === nodeId);
    if (!node) {
      return err(domainError("NOT_FOUND", "The step this run serves is not in its pinned version."));
    }

    const schema = this.support.resolveSchema(node);
    if (schema.error) return schema;
    return ok({
      schema: schema.data,
      context: {
        stageConfigDigest: await digestOf({
          fields: schema.data.fields,
          guidance: schema.data.input.guidance,
          cardinality: schema.data.input.cardinality,
          contextDocs: schema.data.output.contextDocs.map((doc) => doc.extractedText ?? ""),
        }),
        model,
      },
    });
  }

  supportedStages(): RunStageName[] {
    const extras = Object.keys(this.support.stageHandlers ?? {}) as RunStageName[];
    return RUN_STAGE_ORDER.filter((name) => name === "extract" || name === "summary" || extras.includes(name));
  }

  otherStageCalls(): Partial<Record<RunStageName, (documentCount: number) => number>> {
    const calls: Partial<Record<RunStageName, (documentCount: number) => number>> = {};
    for (const [name, definition] of Object.entries(this.support.stageHandlers ?? {})) {
      if (definition) calls[name as RunStageName] = definition.estimateCalls;
    }
    return calls;
  }

  // Marks extract running the first time the run is advanced, so the stage list
  // reads as in progress rather than pending while documents are processed.
  async begin(run: ExtractionRun): Promise<Result<void>> {
    const stages = run.stages ?? [];
    if (stageNamed(stages, "extract")?.status !== "pending") return ok(undefined);
    return this.runs.recordStages(run.id, beginStage(stages, "extract"));
  }

  async countSkipped(run: ExtractionRun): Promise<Result<void>> {
    return this.runs.recordStages(run.id, countSkippedUnit(run.stages ?? [], "extract"));
  }

  // Once every document has settled: closes extract from the database counts,
  // runs each later declared stage in order, and settles the run. A stage that
  // fails is labelled and the next still runs, carrying what it followed.
  async finish(run: ExtractionRun): Promise<Result<void>> {
    const counts = await this.runs.countByStatus(run.id);
    if (counts.error) return counts;

    let stages = run.stages ?? [];
    const extract = stageNamed(stages, "extract");
    if (extract && extract.status !== "done" && extract.status !== "failed") {
      stages = finishStage(stages, "extract", {
        done: counts.data.complete,
        failed: counts.data.failed + counts.data.unreadable,
        skipped: extract.unitsSkipped,
      });
      const recorded = await this.runs.recordStages(run.id, stages);
      if (recorded.error) return recorded;
    }

    for (const name of RUN_STAGE_ORDER) {
      if (name === "extract") continue;
      const declared = stageNamed(stages, name);
      if (!declared || declared.status === "done" || declared.status === "failed") continue;

      stages = beginStage(stages, name);
      const begun = await this.runs.recordStages(run.id, stages);
      if (begun.error) return begun;

      const outcome = await this.handlerFor(name)(run);
      stages = finishStage(
        stages,
        name,
        outcome.error ? { done: 0, failed: 1, skipped: 0 } : outcome.data,
      );
      const finished = await this.runs.recordStages(run.id, stages);
      if (finished.error) return finished;
    }

    return this.runs.updateRunStatus(run.id, settledRunStatus(run));
  }

  private handlerFor(name: RunStageName): StageHandler {
    if (name === "summary") return this.support.summary ?? summaryHandler;
    return this.support.stageHandlers?.[name as "adjudicate" | "findings"]?.run ?? summaryHandler;
  }
}
