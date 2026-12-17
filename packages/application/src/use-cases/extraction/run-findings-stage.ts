import {
  detectFindings,
  describeFinding,
  domainError,
  err,
  findingsOf,
  analyseRulesOf,
  ok,
  refuseUncitedFinding,
  statementIntroducesNumbers,
  type AnalyseNodeConfig,
  type ExtractionDocument,
  type ExtractionRecord,
  type ExtractionRun,
  type FindingCandidate,
  type FindingCoverage,
  type IExtractionRunRepository,
  type IFindingRepository,
  type IFlowVersionRepository,
  type ILanguageModel,
  type NewFinding,
  type Result,
  type StageCounts,
} from "@wayfinder/domain";

export const FINDING_STATEMENT_SYSTEM =
  "You word one finding about a set of documents for a non-technical reviewer. " +
  "Write one or two plain sentences. Use only the numbers in the basis you are given: " +
  "never add, estimate or recompute a figure, and do not state anything the basis does not.";

// The `findings` stage (ADR-074): candidates are found by code from the records
// and verdicts the earlier stages left, and the model is only asked to word each
// from its basis. A statement that carries a figure the basis lacks is dropped
// for the stage's own wording, so a number in a finding is always a computed one.
export class RunFindingsStage {
  constructor(
    private readonly runs: Pick<
      IExtractionRunRepository,
      "getRun" | "listRecords" | "listDocuments"
    >,
    private readonly flowVersions: Pick<IFlowVersionRepository, "getById">,
    private readonly findings: Pick<IFindingRepository, "replaceForRun">,
    private readonly languageModel: Pick<ILanguageModel, "generateText">,
  ) {}

  async handle(run: ExtractionRun): Promise<Result<StageCounts>> {
    const config = await this.configOf(run);
    if (config.error) return config;
    const settings = findingsOf(config.data);
    if (!settings) return ok({ done: 0, failed: 0, skipped: 0 });

    const documents = await this.runs.listDocuments(run.id);
    if (documents.error) return documents;
    const records = await this.runs.listRecords(run.id);
    if (records.error) return records;
    const current = await this.runs.getRun(run.id);
    if (current.error) return current;

    const analysed = this.analysedRecords(records.data, documents.data);
    const coverage = this.coverageOf(analysed.length, documents.data, current.data);
    const candidates = detectFindings(analysed, analyseRulesOf(config.data), settings);

    const counts: StageCounts = { done: 0, failed: 0, skipped: 0 };
    const written: NewFinding[] = [];
    for (const candidate of candidates) {
      if (refuseUncitedFinding(candidate).error) {
        counts.failed += 1;
        continue;
      }
      written.push({ ...candidate, statement: await this.statementFor(run, candidate), coverage });
      counts.done += 1;
    }

    const stored = await this.findings.replaceForRun(run.id, written);
    return stored.error ? stored : ok(counts);
  }

  private async configOf(run: ExtractionRun): Promise<Result<AnalyseNodeConfig>> {
    if (run.flowVersionId === null || run.nodeId == null) {
      return err(
        domainError(
          "VALIDATION_FAILED",
          "This run has no version or step to read findings settings from.",
        ),
      );
    }
    const version = await this.flowVersions.getById(run.flowVersionId);
    if (version.error) return version;
    const node = version.data?.snapshot.nodes.find((candidate) => candidate.id === run.nodeId);
    if (!node)
      return err(
        domainError("NOT_FOUND", "The step this run serves is not in its pinned version."),
      );
    return ok(node.config as AnalyseNodeConfig);
  }

  private analysedRecords(
    records: ExtractionRecord[],
    documents: ExtractionDocument[],
  ): ExtractionRecord[] {
    const complete = new Set(
      documents.filter((document) => document.status === "complete").map((document) => document.id),
    );
    return records.filter(
      (record) =>
        record.sourceDocumentIds[0] !== undefined && complete.has(record.sourceDocumentIds[0]),
    );
  }

  private coverageOf(
    analysedCount: number,
    documents: ExtractionDocument[],
    run: ExtractionRun,
  ): FindingCoverage {
    return {
      documentsAnalysed: analysedCount,
      excluded: documents
        .filter((document) => document.status !== "complete")
        .map((document) => ({
          documentId: document.id,
          filename: document.filename,
          reason: document.error ?? `The document was ${document.status}.`,
        })),
      ranAfterFailed: run.stages?.find((stage) => stage.name === "findings")?.ranAfterFailed ?? [],
    };
  }

  private async statementFor(run: ExtractionRun, candidate: FindingCandidate): Promise<string> {
    const written = await this.languageModel.generateText({
      purpose: "analyse-finding-statement",
      flowId: run.flowId,
      sessionId: run.sessionId ?? null,
      system: FINDING_STATEMENT_SYSTEM,
      prompt: `Kind of finding: ${candidate.kind}\nBasis:\n${JSON.stringify(candidate.computedBasis, null, 2)}`,
      reasoning: "off",
    });
    const statement = written.error ? "" : written.data.text.trim();
    if (statement.length === 0 || statementIntroducesNumbers(statement, candidate.computedBasis)) {
      return describeFinding(candidate);
    }
    return statement;
  }
}
