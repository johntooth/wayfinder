import {
  declareRunStages,
  domainError,
  err,
  ok,
  type ExtractionDraftDocument,
  type ExtractionPromptBudget,
  type ExtractionRun,
  type IExtractionRunRepository,
  type IFlowVersionRepository,
  type ModelStamp,
  type NewExtractionDocument,
  type Result,
  type RunStageName,
} from "@wayfinder/domain";
import { estimateRunFit } from "./estimate-run-fit";
import { SessionRunStages, type SessionRunSupport } from "./session-run-stages";

export interface StartSessionRunInput {
  sessionId: string;
  flowId: string;
  // The version the session is pinned to; the run reads its schema from there.
  flowVersionId: string | null;
  nodeId: string;
  userId: string;
  documents: NewExtractionDocument[];
  stages: RunStageName[];
  model: string;
  stagePromptDigests?: ModelStamp["stagePromptDigests"];
}

export interface StartSessionRunOptions {
  resolvePromptBudget: () => Promise<ExtractionPromptBudget>;
  summaryRecordCap?: number;
}

const DEFAULT_SUMMARY_RECORD_CAP = 50;

// Starts the extraction run behind a guided session's analyse step (ADR-072 §1).
// Everything that can refuse does so here, before a row is written: the pinned
// version, the step's schema, the documents, the declared stages and the fit
// estimate. The run is then advanced by the same batch engine as any other.
export class StartSessionRun {
  private readonly stages: SessionRunStages;

  constructor(
    private readonly runs: IExtractionRunRepository,
    flowVersions: IFlowVersionRepository,
    support: SessionRunSupport,
    private readonly options: StartSessionRunOptions,
  ) {
    this.stages = new SessionRunStages(runs, flowVersions, support);
  }

  async execute(input: StartSessionRunInput): Promise<Result<ExtractionRun>> {
    if (input.flowVersionId === null) {
      return err(domainError("VALIDATION_FAILED", "This session is not pinned to a flow version, so it cannot be analysed."));
    }
    if (input.documents.length === 0) {
      return err(domainError("VALIDATION_FAILED", "There are no documents to analyse."));
    }

    const declared = this.declaredStages(input.stages);
    if (declared.error) return declared;

    const loaded = await this.stages.loadFor(input.flowVersionId, input.nodeId, input.model);
    if (loaded.error) return loaded;

    const blocked = await this.fitProblem(input, loaded.data.schema, declared.data);
    if (blocked) return err(blocked);

    return this.materialise(input, input.flowVersionId, declared.data);
  }

  private declaredStages(requested: RunStageName[]): Result<RunStageName[]> {
    const supported = this.stages.supportedStages();
    const unsupported = requested.filter((name) => !supported.includes(name));
    if (unsupported.length > 0) {
      return err(
        domainError("VALIDATION_FAILED", `This deployment cannot run the ${unsupported.join(", ")} stage.`),
      );
    }
    return ok(Array.from(new Set<RunStageName>(["extract", ...requested])));
  }

  private async fitProblem(
    input: StartSessionRunInput,
    schema: Parameters<typeof estimateRunFit>[0]["schema"],
    stages: RunStageName[],
  ) {
    const fit = estimateRunFit({
      schema,
      documents: input.documents.map(
        (document, index): ExtractionDraftDocument => ({
          id: `pending-${index}`,
          flowId: input.flowId,
          ...document,
          textLength: null,
        }),
      ),
      budget: await this.options.resolvePromptBudget(),
      summaryRecordCap: this.options.summaryRecordCap ?? DEFAULT_SUMMARY_RECORD_CAP,
      stages,
      otherStageCalls: this.stages.otherStageCalls(),
    });
    if (!fit.blocking) return null;
    return domainError(
      "VALIDATION_FAILED",
      "The step's instructions and context leave no room for any document text in one model call.",
    );
  }

  private async materialise(
    input: StartSessionRunInput,
    flowVersionId: string,
    stages: RunStageName[],
  ): Promise<Result<ExtractionRun>> {
    const run = await this.runs.createRun({
      flowId: input.flowId,
      flowVersionId,
      initiatedByUserId: input.userId,
      mode: "full",
      previewBoundary: 0,
      sessionId: input.sessionId,
      nodeId: input.nodeId,
      stages: declareRunStages(stages),
      modelStamp: { model: input.model, stagePromptDigests: input.stagePromptDigests ?? {} },
    });
    if (run.error) return run;

    const added = await this.runs.addDocuments(run.data.id, input.documents);
    if (added.error) return added;

    const seeded = await this.runs.seedRecords(
      run.data.id,
      added.data.map((document, ordinal) => ({
        ordinal,
        label: document.filename,
        sourceDocumentIds: [document.id],
      })),
    );
    if (seeded.error) return seeded;

    return this.runs.getRun(run.data.id);
  }
}
