import {
  AdjudicateRun,
  AdvanceBatchRuns,
  analyseSessionRunSupport,
  GetAnalyseResult,
  ReverifyRunEvidence,
  RunFindingsStage,
  OverrideVerdict,
  WriteEvidenceTable,
  RunAnalyseNode,
  StartSessionRun,
  CancelRun,
  ContinueRun,
  CreateExtractionFlow,
  EditRecordField,
  ExportRunResults,
  GenerateRunDocuments,
  GetExtractionRunReport,
  GetExtractionSchema,
  LoadSlotStatuses,
  ResolveContributionDocuments,
  WithholdCrossOrganisationContributions,
  ListDraftDocuments,
  ListExtractionFlows,
  ListExtractionFlowsForUser,
  MarkRunComplete,
  ProcessExtractionTask,
  ProposeExtractionFields,
  RemoveDraftDocument,
  RetryFailed,
  RunSampleExtraction,
  SaveExtractionSchema,
  StartBatchRun,
  UploadDraftDocuments,
} from "@wayfinder/application";
import {
  AiFieldProposer,
  CsvWriter,
  DrizzleExtractionDraftRepository,
  DrizzleExtractionRunRepository,
  DrizzleFindingRepository,
  DrizzleSessionHandoffRepository,
  DrizzleStageReceiptRepository,
  SniffingDocumentTypeDetector,
  XlsxWriter,
  ZipIngestor,
  type createDatabase,
} from "@wayfinder/adapters";
import type {
  ExtractionPromptBudget,
  IAuditLogger,
  IClock,
  IDocumentExtractor,
  IDocumentGenerator,
  IFlowRepository,
  IFlowVersionRepository,
  ILanguageModel,
  IObjectStorage,
  IScheduleRepository,
  IUserRepository,
  ISessionMessageRepository,
  ISessionRepository,
  ISessionStepOutputRepository,
  ISessionUploadRepository,
} from "@wayfinder/domain";

type Database = ReturnType<typeof createDatabase>;

interface ExtractionDependencies {
  db: Database;
  flows: IFlowRepository;
  flowVersions: IFlowVersionRepository;
  languageModel: ILanguageModel;
  documentExtractor: IDocumentExtractor;
  documentGenerator: IDocumentGenerator;
  objectStorage: IObjectStorage;
  auditLogger: IAuditLogger;
  // Resolved per tick from the admin ExtractionConfig so a caller-driven tick
  // honours the same per-run spend cap as the background worker (ADR-033 §9).
  resolveCostCeilingUsd: () => Promise<number>;
  // The admin size limits resolved against the extraction model (issue #335).
  resolvePromptBudget: () => Promise<ExtractionPromptBudget>;
  // For the analyse step, which starts runs on behalf of a session (ADR-072).
  sessions: ISessionRepository;
  sessionUploads: ISessionUploadRepository;
  sessionMessages: ISessionMessageRepository;
  schedules: IScheduleRepository;
  clock: IClock;
  users: IUserRepository;
  sessionStepOutputs: ISessionStepOutputRepository;
  resolveModelName: () => Promise<string>;
}

// The extraction-flow ("Synthesise Information") module (ADR-033), factored out
// of container.ts to keep that file under the source-size ratchet. Returns both
// the run repository (surfaced in `repos` for the run router) and the use-cases.
export const buildExtractionModule = ({
  db,
  flows,
  flowVersions,
  languageModel,
  documentExtractor,
  documentGenerator,
  objectStorage,
  auditLogger,
  resolveCostCeilingUsd,
  resolvePromptBudget,
  sessions,
  sessionUploads,
  sessionMessages,
  schedules,
  clock,
  users,
  sessionStepOutputs,
  resolveModelName,
}: ExtractionDependencies) => {
  const extractionRuns = new DrizzleExtractionRunRepository(db);
  const extractionDrafts = new DrizzleExtractionDraftRepository(db);
  const archiveExtractor = new ZipIngestor();
  const spreadsheetWriter = new XlsxWriter();
  const csvWriter = new CsvWriter();
  const proposeExtractionFields = new ProposeExtractionFields(
    extractionRuns,
    extractionDrafts,
    flowVersions,
    new SaveExtractionSchema(flows, flowVersions),
    objectStorage,
    documentExtractor,
    new AiFieldProposer(languageModel),
  );

  const stageReceipts = new DrizzleStageReceiptRepository(db);
  const processExtractionTask = new ProcessExtractionTask(
    extractionRuns,
    objectStorage,
    documentExtractor,
    languageModel,
    { resolvePromptBudget },
    stageReceipts,
  );
  const findings = new DrizzleFindingRepository(db);
  const sessionHandoffs = new DrizzleSessionHandoffRepository(db);
  const withholdCrossOrganisation = new WithholdCrossOrganisationContributions({
    handoffs: sessionHandoffs,
    sessions,
    flows,
    users,
    flowVersions,
  });
  const getAnalyseResult = new GetAnalyseResult(
    extractionRuns,
    flowVersions,
    findings,
    new LoadSlotStatuses({ sessions, flowVersions, handoffs: sessionHandoffs, schedules, clock }),
    withholdCrossOrganisation,
  );
  const writeEvidenceTable = new WriteEvidenceTable(getAnalyseResult, spreadsheetWriter, objectStorage);
  const sessionRunSupport = analyseSessionRunSupport(
    new AdjudicateRun(
      extractionRuns,
      flowVersions,
      objectStorage,
      documentExtractor,
      languageModel,
      stageReceipts,
      { resolvePromptBudget },
    ),
    writeEvidenceTable,
    new RunFindingsStage(extractionRuns, flowVersions, findings, languageModel),
  );
  const editRecordField = new EditRecordField(extractionRuns, auditLogger);

  return {
    repository: extractionRuns,
    draftRepository: extractionDrafts,
    useCases: {
      createExtractionFlow: new CreateExtractionFlow(flows),
      uploadDraftDocuments: new UploadDraftDocuments(
        extractionDrafts,
        objectStorage,
        archiveExtractor,
        new SniffingDocumentTypeDetector(),
        documentExtractor,
      ),
      listDraftDocuments: new ListDraftDocuments(extractionDrafts),
      removeDraftDocument: new RemoveDraftDocument(extractionDrafts, objectStorage),
      saveExtractionSchema: new SaveExtractionSchema(flows, flowVersions),
      getExtractionSchema: new GetExtractionSchema(flowVersions),
      listExtractionFlows: new ListExtractionFlows(flows),
      listExtractionFlowsForUser: new ListExtractionFlowsForUser(flows),
      runSampleExtraction: new RunSampleExtraction(languageModel, documentExtractor),
      startBatchRun: new StartBatchRun(
        flowVersions,
        extractionRuns,
        objectStorage,
        archiveExtractor,
        languageModel,
        documentExtractor,
        extractionDrafts,
        auditLogger,
      ),
      processExtractionTask,
      advanceBatchRuns: new AdvanceBatchRuns(
        extractionRuns,
        flowVersions,
        processExtractionTask,
        { resolveCostCeilingUsd },
        proposeExtractionFields,
        sessionRunSupport,
      ),
      cancelRun: new CancelRun(extractionRuns),
      retryFailed: new RetryFailed(extractionRuns),
      continueRun: new ContinueRun(extractionRuns),
      exportRunResults: new ExportRunResults(
        extractionRuns,
        flowVersions,
        spreadsheetWriter,
        csvWriter,
        objectStorage,
        auditLogger,
      ),
      generateRunDocuments: new GenerateRunDocuments(
        extractionRuns,
        flowVersions,
        documentGenerator,
        objectStorage,
        languageModel,
        auditLogger,
      ),
      editRecordField,
      runAnalyseNode: new RunAnalyseNode(
        sessions,
        sessionUploads,
        new StartSessionRun(extractionRuns, flowVersions, sessionRunSupport, { resolvePromptBudget }),
        extractionRuns,
        { resolveModel: resolveModelName, now: () => new Date() },
        new ResolveContributionDocuments({
          handoffs: sessionHandoffs,
          sessionUploads,
          sessionMessages,
          withholding: withholdCrossOrganisation,
        }),
      ),
      getAnalyseResult,
      reverifyRunEvidence: new ReverifyRunEvidence(extractionRuns, objectStorage, documentExtractor, auditLogger),
      overrideVerdict: new OverrideVerdict(
        extractionRuns,
        flowVersions,
        editRecordField,
        sessionStepOutputs,
        writeEvidenceTable,
      ),
      markRunComplete: new MarkRunComplete(extractionRuns, auditLogger),
      getExtractionRunReport: new GetExtractionRunReport(extractionRuns, flowVersions),
    },
  };
};
