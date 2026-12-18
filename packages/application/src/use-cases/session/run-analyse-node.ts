import {
  analyseContributionsOf,
  analyseDocumentStepsOf,
  analyseExtractionSchema,
  analyseRulesOf,
  domainError,
  err,
  findingsOf,
  ok,
  selectUploadsForSteps,
  type AnalyseNodeConfig,
  type ExtractionRun,
  type Flow,
  type FlowNode,
  type IExtractionRunRepository,
  type ISessionRepository,
  type ISessionUploadRepository,
  type NewExtractionDocument,
  type Result,
  type RunStageName,
  type Session,
  type SessionMessage,
} from "@wayfinder/domain";
import { digestOf } from "../../services/digest";
import { buildAdjudicationSystemPrompt } from "../extraction/build-adjudication-prompt";
import { buildExtractionSystemPrompt } from "../extraction/build-extraction-prompt";
import { FINDING_STATEMENT_SYSTEM } from "../extraction/run-findings-stage";
import type { StartSessionRunInput } from "../extraction/start-session-run";
import { updatePendingExecutions } from "./pending-executions";
import type { ResolveContributionDocuments } from "./resolve-contribution-documents";

export interface RunAnalyseNodeInput {
  session: Session;
  flow: Flow;
  node: FlowNode;
  messages: SessionMessage[];
  userId: string;
}

export interface RunAnalyseNodeOutput {
  runId: string;
}

export interface RunAnalyseNodeOptions {
  // The model the run will use, recorded on it so results stay comparable
  // across runs when the model changes (ADR-072 §5).
  resolveModel: () => Promise<string>;
  now: () => Date;
}

interface RunStarter {
  execute(input: StartSessionRunInput): Promise<Result<ExtractionRun>>;
}

// The findings stage is declared only for a step that asks for findings, so a
// step that does not pays for no stage it never uses (ADR-072 §6).
const stagesFor = (config: AnalyseNodeConfig): RunStageName[] =>
  findingsOf(config)
    ? ["extract", "adjudicate", "findings", "summary"]
    : ["extract", "adjudicate", "summary"];

// Reaching an analyse step starts one session run over the step's documents and
// parks the session on it (ADR-072 §1). The session never iterates documents
// itself: the batch engine advances the run, and `SettleAnalyseRuns` resumes the
// session when it settles. The run id is the pending entry's correlation id, so
// reaching the step again finds the run already waiting rather than starting a
// second one.
export class RunAnalyseNode {
  constructor(
    private readonly sessions: ISessionRepository,
    private readonly sessionUploads: ISessionUploadRepository,
    private readonly startSessionRun: RunStarter,
    private readonly runs: Pick<IExtractionRunRepository, "updateRunStatus">,
    private readonly options: RunAnalyseNodeOptions,
    private readonly contributions: Pick<ResolveContributionDocuments, "execute">,
  ) {}

  async execute(input: RunAnalyseNodeInput): Promise<Result<RunAnalyseNodeOutput>> {
    const waiting = Object.values(input.session.pendingExecutions).find(
      (entry) => entry.nodeId === input.node.id && entry.extractionRunId,
    );
    if (waiting?.extractionRunId) return ok({ runId: waiting.extractionRunId });

    const config = input.node.config as AnalyseNodeConfig;
    const schema = analyseExtractionSchema(config);
    if (schema.error) return schema;

    const documents = await this.documentsFor(input, config);
    if (documents.error) return documents;

    const started = await this.startSessionRun.execute({
      sessionId: input.session.id,
      flowId: input.flow.id,
      flowVersionId: input.session.flowVersionId ?? null,
      nodeId: input.node.id,
      userId: input.userId,
      documents: documents.data,
      stages: stagesFor(config),
      model: await this.options.resolveModel(),
      stagePromptDigests: {
        extract: await digestOf(
          buildExtractionSystemPrompt({
            fields: schema.data.fields,
            guidance: schema.data.input.guidance,
            contextDocs: [],
          }),
        ),
        adjudicate: await digestOf(
          buildAdjudicationSystemPrompt({
            rules: analyseRulesOf(config),
            guidance: config.instruction ?? "",
          }),
        ),
        ...(findingsOf(config) ? { findings: await digestOf(FINDING_STATEMENT_SYSTEM) } : {}),
      },
    });
    if (started.error) return started;

    const runId = started.data.id;
    const parked = await updatePendingExecutions(this.sessions, input.session.id, (pending) => ({
      ...pending,
      [runId]: {
        nodeId: input.node.id,
        status: "pending",
        sentAt: this.options.now().toISOString(),
        extractionRunId: runId,
      },
    }));
    if (parked.error) {
      // A run nothing waits on would spend money and never be read.
      await this.runs.updateRunStatus(runId, "cancelled");
      return parked;
    }
    return ok({ runId });
  }

  private async documentsFor(
    input: RunAnalyseNodeInput,
    config: AnalyseNodeConfig,
  ): Promise<Result<NewExtractionDocument[]>> {
    const sources = analyseContributionsOf(config);
    const steps = analyseDocumentStepsOf(config);
    const contributed =
      sources.length > 0
        ? await this.contributions.execute({ session: input.session, sources })
        : ok<NewExtractionDocument[]>([]);
    if (contributed.error) return contributed;

    // Naming slots without naming steps means the case's documents alone, not
    // every file this session holds, which would include the carried copies of
    // the same contributions.
    const readsOwnUploads = sources.length === 0 || steps.length > 0;
    const own = readsOwnUploads ? await this.ownDocuments(input, steps) : ok<NewExtractionDocument[]>([]);
    if (own.error) return own;

    const documents = [...own.data, ...contributed.data];
    if (documents.length > 0) return ok(documents);
    return err(
      domainError(
        "VALIDATION_FAILED",
        sources.length > 0
          ? "No contribution has supplied documents for this step to analyse."
          : "There are no uploaded documents for this step to analyse.",
      ),
    );
  }

  private async ownDocuments(input: RunAnalyseNodeInput, steps: string[]): Promise<Result<NewExtractionDocument[]>> {
    const uploads = await this.sessionUploads.listBySession(input.session.id);
    if (uploads.error) return uploads;
    return ok(
      selectUploadsForSteps(uploads.data, input.messages, steps).map((upload) => ({
        filename: upload.filename,
        treePath: upload.filename,
        storageKey: upload.storagePath,
        mimeType: upload.mimeType,
      })),
    );
  }
}
