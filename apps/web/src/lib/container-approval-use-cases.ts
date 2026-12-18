import {
  AuthoriseApprovalRequest,
  ApplyApprovalSignature,
  ApproverEditSubjectFields,
  ConfirmAndSend,
  DecideApproval,
  DecisionGovernance,
  GetDecisionChecks,
  GetSigningRequirement,
  LoadDecisionLineage,
  SendChangesToContribution,
  ListApprovals,
  ListApprovalsWithContext,
  LoadPendingApproval,
  RecordOffSystemApproval,
  ResolveApprovalSubject,
  ReassignApproval,
  ResolveDecisionNotifyTargets,
  SeparationOfDutiesCheck,
  SuggestApprover,
  WithdrawApproval,
  type ReverifyRunEvidence,
  type DecisionSigningDeps,
  type PdfRenderingDeps,
  type UpdateDocumentFields,
  type UpdateStructuredStepOutput,
} from "@wayfinder/application";
import { DrizzleSessionHandoffRepository, type Database } from "@wayfinder/adapters";
import type {
  IApprovalRepository,
  IAuditLogger,
  IAuthenticationTimeReader,
  IClock,
  IDocumentChunkRepository,
  IDocumentGenerator,
  IExtractionRunRepository,
  IEmbeddingsProvider,
  IFlowEdgeRepository,
  IFlowRepository,
  IFlowVersionRepository,
  IFlowNodeRepository,
  ILanguageModel,
  IObjectStorage,
  IReportingLineResolver,
  ISessionMessageRepository,
  ISessionParticipantRepository,
  ISessionRepository,
  ISessionStepOutputRepository,
  ISessionUploadRepository,
  IUnitOfWork,
  IUserRepository,
  Sha256Hex,
} from "@wayfinder/domain";

export interface ApprovalUseCaseDeps {
  unitOfWork: IUnitOfWork;
  approvals: IApprovalRepository;
  sessions: ISessionRepository;
  sessionParticipants: ISessionParticipantRepository;
  sessionMessages: ISessionMessageRepository;
  sessionStepOutputs: ISessionStepOutputRepository;
  flowNodes: IFlowNodeRepository;
  flowEdges: IFlowEdgeRepository;
  flowVersions: IFlowVersionRepository;
  flows: IFlowRepository;
  users: IUserRepository;
  auditLogger: IAuditLogger;
  languageModel: ILanguageModel;
  documentGenerator: IDocumentGenerator;
  objectStorage: IObjectStorage;
  reportingLineResolver: IReportingLineResolver;
  embeddings: IEmbeddingsProvider;
  documentChunks: IDocumentChunkRepository;
  sha256Hex: Sha256Hex;
  clock: IClock;
  updateDocumentFields: UpdateDocumentFields;
  // An approver correcting a structured record (an AI task's output) has no
  // document to edit, so the record path is wired alongside (ADR-065 §3).
  updateStructuredStepOutput: UpdateStructuredStepOutput;
  notifyOnApprovalRequested: ConstructorParameters<typeof ConfirmAndSend>[2];
  notifyOnApprovalDecided: ConstructorParameters<typeof DecideApproval>[6];
  notifyOnApprovalWithdrawn: ConstructorParameters<typeof WithdrawApproval>[8];
  notifyOnApprovalReassigned: ConstructorParameters<typeof ReassignApproval>[5];
  // Document signatures (ADR-067): rendering a PDF beside the signed revision,
  // and the signature-method gate on the decision itself.
  pdfRendering: PdfRenderingDeps;
  decisionSigning: DecisionSigningDeps;
  // The decision re-checks the evidence an analyse step's output rests on (ADR-078 §3).
  extractionRuns: IExtractionRunRepository;
  reverifyRunEvidence: ReverifyRunEvidence;
  // When a decision's session signed in, for steps that require a recent sign-in (ADR-078 §4).
  authenticationTime: IAuthenticationTimeReader;
  // A decision that followed a handoff freezes where its inputs came from (ADR-077 §1).
  sessionUploads: ISessionUploadRepository;
  db: Database;
}

// The approval use-case cluster, factored out of the main container to keep
// container.ts under the source-size ceiling. Spread into the container's
// `useCases` map; behaviour and wiring are unchanged.
export const buildApprovalUseCases = (deps: ApprovalUseCaseDeps) => {
  // Shared, not constructed twice: the gate and the approver's context must
  // resolve the subject the same way or they drift apart (ADR-040 §2).
  const resolveApprovalSubject = new ResolveApprovalSubject(
    deps.approvals,
    deps.flowNodes,
    deps.sessionStepOutputs,
    deps.sessionMessages,
    deps.languageModel,
  );

  const applyApprovalSignature = new ApplyApprovalSignature(
    deps.approvals,
    deps.flowNodes,
    deps.sessionMessages,
    deps.sessionStepOutputs,
    deps.documentGenerator,
    deps.objectStorage,
    deps.pdfRendering,
  );

  // One check for every route to an approval, so assigning, reassigning,
  // nominating off-system and deciding are held to the same rules (ADR-078 §2).
  const sessionHandoffs = new DrizzleSessionHandoffRepository(deps.db);
  const separationCheck = new SeparationOfDutiesCheck(
    { flowVersions: deps.flowVersions, flowNodes: deps.flowNodes, flowEdges: deps.flowEdges },
    deps.sessions,
    deps.approvals,
    deps.sessionParticipants,
    deps.users,
    { handoffs: sessionHandoffs, flows: deps.flows },
  );
  // Read at decision time to freeze the lineage, and by the governance re-check
  // of the analyse runs it reaches (ADR-077 §1, ADR-078 §3).
  const loadDecisionLineage = new LoadDecisionLineage({
    sessions: deps.sessions,
    handoffs: sessionHandoffs,
    approvals: deps.approvals,
    sessionUploads: deps.sessionUploads,
    sessionMessages: deps.sessionMessages,
    flowVersions: deps.flowVersions,
    extractionRuns: deps.extractionRuns,
  });
  const decisionGovernance = new DecisionGovernance(separationCheck, deps.auditLogger, {
    flowNodes: deps.flowNodes,
    flowEdges: deps.flowEdges,
    flowVersions: deps.flowVersions,
    sessions: deps.sessions,
    runs: deps.extractionRuns,
    reverify: deps.reverifyRunEvidence,
  }, {
    flowNodes: deps.flowNodes,
    flowEdges: deps.flowEdges,
    flowVersions: deps.flowVersions,
    sessions: deps.sessions,
    reader: deps.authenticationTime,
    now: () => deps.clock.now(),
  }, { lineage: loadDecisionLineage, reverify: deps.reverifyRunEvidence });

  // Shared with the off-system path, which delegates the decision itself rather
  // than duplicating the commit, advance, projection, signature and
  // notification (ADR-055 §2).
  const decideApproval = new DecideApproval(
    deps.unitOfWork,
    deps.approvals,
    deps.sessions,
    deps.flowEdges,
    deps.sessionStepOutputs,
    deps.auditLogger,
    deps.notifyOnApprovalDecided,
    deps.sessionMessages,
    deps.users,
    deps.flowNodes,
    deps.sha256Hex,
    resolveApprovalSubject,
    applyApprovalSignature,
    deps.decisionSigning,
    decisionGovernance,
    loadDecisionLineage,
    new SendChangesToContribution({
      handoffs: sessionHandoffs,
      sessions: deps.sessions,
      flowNodes: deps.flowNodes,
      flowEdges: deps.flowEdges,
      sessionStepOutputs: deps.sessionStepOutputs,
    }),
  );

  return {
    resolveApprovalSubject,
    applyApprovalSignature,
    decideApproval,
    recordOffSystemApproval: new RecordOffSystemApproval(
      deps.approvals,
      deps.sessions,
      deps.flowNodes,
      deps.objectStorage,
      deps.auditLogger,
      decideApproval,
      deps.clock,
    ),
    approverEditSubjectFields: new ApproverEditSubjectFields(
      deps.approvals,
      deps.users,
      deps.sessionMessages,
      deps.updateDocumentFields,
      deps.flowNodes,
      {
        sessionStepOutputs: deps.sessionStepOutputs,
        updateStructuredStepOutput: deps.updateStructuredStepOutput,
      },
    ),
    suggestApprover: new SuggestApprover(
      deps.approvals,
      deps.flowNodes,
      deps.reportingLineResolver,
      deps.users,
      deps.sessions,
      deps.embeddings,
      deps.documentChunks,
      deps.languageModel,
      separationCheck,
    ),
    confirmAndSend: new ConfirmAndSend(
      deps.approvals,
      deps.auditLogger,
      deps.notifyOnApprovalRequested,
      separationCheck,
    ),
    withdrawApproval: new WithdrawApproval(
      deps.unitOfWork,
      deps.approvals,
      deps.sessions,
      deps.sessionStepOutputs,
      deps.auditLogger,
      deps.sessionMessages,
      deps.users,
      deps.flowNodes,
      deps.notifyOnApprovalWithdrawn,
    ),
    reassignApproval: new ReassignApproval(
      deps.approvals,
      deps.sessions,
      deps.auditLogger,
      deps.sessionMessages,
      deps.users,
      deps.notifyOnApprovalReassigned,
      deps.notifyOnApprovalRequested,
      separationCheck,
    ),
    getDecisionChecks: new GetDecisionChecks(deps.approvals, decisionGovernance, resolveApprovalSubject, deps.users),
    loadPendingApproval: new LoadPendingApproval(deps.approvals, deps.users),
    authoriseApprovalRequest: new AuthoriseApprovalRequest(
      deps.approvals,
      deps.sessions,
      deps.sessionParticipants,
      deps.users,
    ),
    getSigningRequirement: new GetSigningRequirement(
      deps.approvals,
      deps.flowNodes,
      resolveApprovalSubject,
      deps.decisionSigning.loadSignatureConfig,
      deps.decisionSigning.drawnSignatures,
    ),
    listApprovals: new ListApprovals(deps.approvals),
    listApprovalsWithContext: new ListApprovalsWithContext(
      deps.approvals,
      deps.sessions,
      deps.users,
      deps.sessionMessages,
      deps.sessionStepOutputs,
      deps.flowNodes,
      resolveApprovalSubject,
    ),
    resolveDecisionNotifyTargets: new ResolveDecisionNotifyTargets(
      deps.sessions,
      deps.sessionParticipants,
      deps.users,
      deps.flowNodes,
      deps.approvals,
    ),
  };
};
