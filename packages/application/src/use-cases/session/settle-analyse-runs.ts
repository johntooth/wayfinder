import {
  isTerminalRun,
  ok,
  type AnalyseNodeConfig,
  type ExtractionRun,
  type IExtractionRunRepository,
  type IFlowVersionRepository,
  type PendingExtractionRun,
  type PendingExtractionRunSource,
  type Result,
  type StepOutputField,
} from "@wayfinder/domain";
import { buildAnalyseStepOutput } from "./analyse-step-output";

export interface AnalyseStepResult {
  sessionId: string;
  correlationId: string;
  nodeId: string;
  status: "completed" | "failed";
  data: Record<string, unknown>;
  message?: string;
  stepFields?: StepOutputField[];
}

export interface SettleAnalyseRunsDeps {
  source: PendingExtractionRunSource;
  runs: Pick<IExtractionRunRepository, "getRun" | "listRecords">;
  flowVersions: Pick<IFlowVersionRepository, "getById">;
  // Applies a settled run's result to its step: writes the step output and moves
  // the session on. Recorded once by correlation id, so a repeat is ignored.
  apply: (result: AnalyseStepResult) => Promise<void>;
}

export interface SettleAnalyseRunsOutput {
  checked: number;
  settled: number;
}

// Resumes the sessions waiting on an analyse run (ADR-072 §1). Each pass looks at
// the runs the sessions are parked on and applies the ones that have settled;
// a run still going, or paused for a person to resume, is left for the next pass.
export class SettleAnalyseRuns {
  constructor(private readonly deps: SettleAnalyseRunsDeps) {}

  async execute(input: { limit: number }): Promise<Result<SettleAnalyseRunsOutput>> {
    const waiting = await this.deps.source.listPendingExtractionRuns(input.limit);
    if (waiting.error) return waiting;

    const output: SettleAnalyseRunsOutput = { checked: 0, settled: 0 };
    for (const entry of waiting.data) {
      output.checked += 1;
      const result = await this.resultFor(entry);
      if (!result) continue;
      await this.deps.apply(result);
      output.settled += 1;
    }
    return ok(output);
  }

  private async resultFor(entry: PendingExtractionRun): Promise<AnalyseStepResult | null> {
    const run = await this.deps.runs.getRun(entry.runId);
    if (run.error || !isTerminalRun(run.data)) return null;

    const base = { sessionId: entry.sessionId, correlationId: entry.correlationId, nodeId: entry.nodeId, data: {} };
    if (run.data.status === "cancelled") {
      return { ...base, status: "failed", message: "the analysis run was cancelled" };
    }

    const config = await this.configFor(run.data);
    const records = await this.deps.runs.listRecords(run.data.id);
    if (!config || records.error) return null;

    const output = buildAnalyseStepOutput(config, records.data);
    if (output.documentsAnalysed === 0) {
      return { ...base, status: "failed", message: "no document could be analysed" };
    }

    const excluded = run.data.failedCount + run.data.unreadableCount;
    return {
      ...base,
      status: "completed",
      ...(excluded > 0 ? { message: `${excluded} ${excluded === 1 ? "document" : "documents"} could not be analysed` } : {}),
      stepFields: output.fields,
    };
  }

  private async configFor(run: ExtractionRun): Promise<AnalyseNodeConfig | null> {
    if (run.flowVersionId === null || run.nodeId == null) return null;
    const version = await this.deps.flowVersions.getById(run.flowVersionId);
    if (version.error || !version.data) return null;
    const node = version.data.snapshot.nodes.find((candidate) => candidate.id === run.nodeId);
    return node ? (node.config as AnalyseNodeConfig) : null;
  }
}
