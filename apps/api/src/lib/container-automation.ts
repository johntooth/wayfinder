import {
  ConfigureWebhookTrigger,
  CountWatchesNeedingAttention,
  CreateEventWatch,
  DeleteEventWatch,
  ListEventWatches,
  ListTriggerRuns,
  NotifyUnattendedIncident,
  PauseEventWatch,
  PreviewEventWatch,
  ResumeEventWatch,
  RotateWebhookToken,
  RunAiTaskNode,
  RunEmailNode,
  CarryHandoffDocuments,
  RunHandoffNode,
  SetContributionSlots,
  SetHandoffAcceptance,
  EvaluateJoin,
  SettleWaitingHandoffs,
  SetTriggerInputs,
  SetWebhookHmac,
  StartFlowFromWebhook,
  StartSession,
  StartUnattendedRun,
  TestEventWatch,
  UpdateEventWatch,
  type ConfirmAndSend,
  type NotificationConfig,
  type SessionReferenceReporter,
} from "@wayfinder/application";
import {
  DrizzleCaseRepository,
  DrizzleEventWatchRepository,
  DrizzleFlowTriggerRepository,
  DrizzleSessionHandoffRepository,
  FetchOutboundHttpClient,
  DrizzleUnattendedRunRepository,
  InMemoryRateLimiter,
  SystemClock,
  nodeWebhookCrypto,
  sha256Bytes,
  sha256Hex,
  type createDatabase,
  type SecretCipher,
} from "@wayfinder/adapters";
import type {
  AutomationConfig,
  IApprovalRepository,
  IAuditLogger,
  IDocumentChunkRepository,
  IDocumentIndexer,
  IEmailSender,
  IFlowEdgeRepository,
  IFlowNodeRepository,
  IFlowRepository,
  IClock,
  IFlowVersionRepository,
  IScheduleRepository,
  IGroupRepository,
  ILanguageModel,
  INotificationLogRepository,
  IObjectStorage,
  IReportingLineResolver,
  ISessionMessageRepository,
  ISessionRepository,
  ISessionStepOutputRepository,
  ISessionUploadRepository,
  IUserRepository,
} from "@wayfinder/domain";

export interface AutomationDependencies {
  db: ReturnType<typeof createDatabase>;
  secretCipher: SecretCipher;
  languageModel: ILanguageModel;
  sessions: ISessionRepository;
  sessionUploads: ISessionUploadRepository;
  documentIndexer: IDocumentIndexer;
  documentChunks: Pick<IDocumentChunkRepository, "deleteByStoragePath">;
  sessionMessages: ISessionMessageRepository;
  sessionStepOutputs: ISessionStepOutputRepository;
  flows: IFlowRepository;
  flowNodes: IFlowNodeRepository;
  flowEdges: IFlowEdgeRepository;
  flowVersions: IFlowVersionRepository;
  approvals: IApprovalRepository;
  confirmAndSend: ConfirmAndSend;
  reportingLineResolver: IReportingLineResolver;
  referenceReporter: SessionReferenceReporter;
  users: IUserRepository;
  groups: IGroupRepository;
  objectStorage: IObjectStorage;
  emailSender: IEmailSender;
  notificationLog: INotificationLogRepository;
  notificationConfig: NotificationConfig;
  auditLogger: IAuditLogger;
  schedules: IScheduleRepository;
  clock: IClock;
  loadAutomationConfig: () => Promise<AutomationConfig>;
}

// The unattended-automation module (ADR-063–065), built outside container.ts so
// that file stays under the source-size ceiling. The run driver itself is built
// in lib/automation, because it reaches into the chat machinery.
export const buildAutomation = (deps: AutomationDependencies) => {
  const flowTriggers = new DrizzleFlowTriggerRepository(deps.db, deps.secretCipher);
  const unattendedRuns = new DrizzleUnattendedRunRepository(deps.db);
  const cases = new DrizzleCaseRepository(deps.db);
  const sessionHandoffs = new DrizzleSessionHandoffRepository(deps.db);
  const eventWatches = new DrizzleEventWatchRepository(deps.db, deps.secretCipher);
  const outboundHttp = new FetchOutboundHttpClient();
  const graph = { flowVersions: deps.flowVersions, flowNodes: deps.flowNodes, flowEdges: deps.flowEdges };
  const webhookDependencies = {
    flows: deps.flows,
    triggers: flowTriggers,
    crypto: nodeWebhookCrypto,
    auditLogger: deps.auditLogger,
  };
  const watchLifecycleDependencies = {
    watches: eventWatches,
    auditLogger: deps.auditLogger,
    newId: () => globalThis.crypto.randomUUID(),
    now: () => new Date(),
  };
  const saveWatchDependencies = {
    watches: eventWatches,
    flows: deps.flows,
    users: deps.users,
    auditLogger: deps.auditLogger,
  };
  const startUnattendedRun = new StartUnattendedRun({
    users: deps.users,
    flows: deps.flows,
    flowVersions: deps.flowVersions,
    startSession: new StartSession(deps.sessions, deps.flows, deps.flowNodes, deps.flowEdges, deps.flowVersions),
    sessions: deps.sessions,
    sessionMessages: deps.sessionMessages,
  });

  const settleWaitingHandoffs = new SettleWaitingHandoffs({
    handoffs: sessionHandoffs,
    sessions: deps.sessions,
    approvals: deps.approvals,
    flows: deps.flows,
    sessionStepOutputs: deps.sessionStepOutputs,
    auditLogger: deps.auditLogger,
    sha256Hex,
  });

  const listTriggerRuns = new ListTriggerRuns({ runs: unattendedRuns, graph, approvals: deps.approvals });

  // 60 calls a minute per flow, with a burst of 60 (ADR-064 §3). Per instance,
  // like the chat and auth limiters, until a shared store exists.
  const webhookRateLimiter = new InMemoryRateLimiter({ capacity: 60, refillPerSecond: 1 }, 10_000, new SystemClock());

  return {
    services: { webhookRateLimiter, outboundHttp },
    repos: { flowTriggers, unattendedRuns, eventWatches, cases, sessionHandoffs },
    useCases: {
      runAiTaskNode: new RunAiTaskNode(
        deps.languageModel,
        deps.sessionMessages,
        deps.sessionStepOutputs,
        deps.approvals,
        deps.confirmAndSend,
        deps.reportingLineResolver,
        deps.referenceReporter,
      ),
      runEmailNode: new RunEmailNode({
        users: deps.users,
        groups: deps.groups,
        sessionStepOutputs: deps.sessionStepOutputs,
        sessionMessages: deps.sessionMessages,
        objectStorage: deps.objectStorage,
        emailSender: deps.emailSender,
        auditLogger: deps.auditLogger,
        loadAutomationConfig: deps.loadAutomationConfig,
      }),
      runHandoffNode: new RunHandoffNode({
        flows: deps.flows,
        flowVersions: deps.flowVersions,
        users: deps.users,
        reportingLine: deps.reportingLineResolver,
        sessions: deps.sessions,
        approvals: deps.approvals,
        settleWaiting: settleWaitingHandoffs,
        cases,
        handoffs: sessionHandoffs,
        startRun: startUnattendedRun,
        sessionUploads: deps.sessionUploads,
        documentCarrier: new CarryHandoffDocuments({
          objectStorage: deps.objectStorage,
          sessionUploads: deps.sessionUploads,
          documentIndexer: deps.documentIndexer,
          documentChunks: deps.documentChunks,
          hashBytes: sha256Bytes,
        }),
        languageModel: deps.languageModel,
        sessionMessages: deps.sessionMessages,
        sessionStepOutputs: deps.sessionStepOutputs,
        auditLogger: deps.auditLogger,
        sha256Hex,
        newId: () => globalThis.crypto.randomUUID(),
      }),
      setHandoffAcceptance: new SetHandoffAcceptance(deps.flows),
      setContributionSlots: new SetContributionSlots(deps.flows),
      evaluateJoin: new EvaluateJoin({
        flowVersions: deps.flowVersions,
        handoffs: sessionHandoffs,
        sessionStepOutputs: deps.sessionStepOutputs,
        schedules: deps.schedules,
        clock: deps.clock,
        auditLogger: deps.auditLogger,
      }),
      notifyUnattendedIncident: new NotifyUnattendedIncident(
        deps.notificationLog,
        deps.emailSender,
        deps.users,
        deps.auditLogger,
        deps.notificationConfig,
      ),
      startUnattendedRun,
      listTriggerRuns,
      listEventWatches: new ListEventWatches({ watches: eventWatches, runs: listTriggerRuns }),
      countWatchesNeedingAttention: new CountWatchesNeedingAttention({ watches: eventWatches, runs: unattendedRuns }),
      createEventWatch: new CreateEventWatch(saveWatchDependencies),
      updateEventWatch: new UpdateEventWatch(saveWatchDependencies),
      deleteEventWatch: new DeleteEventWatch(watchLifecycleDependencies),
      pauseEventWatch: new PauseEventWatch(watchLifecycleDependencies),
      resumeEventWatch: new ResumeEventWatch(watchLifecycleDependencies),
      testEventWatch: new TestEventWatch({
        watches: eventWatches,
        http: outboundHttp,
        loadAutomationConfig: deps.loadAutomationConfig,
        auditLogger: deps.auditLogger,
      }),
      previewEventWatch: new PreviewEventWatch(),
      configureWebhookTrigger: new ConfigureWebhookTrigger(webhookDependencies),
      rotateWebhookToken: new RotateWebhookToken(webhookDependencies),
      setWebhookHmac: new SetWebhookHmac(webhookDependencies),
      setTriggerInputs: new SetTriggerInputs(deps.flows),
      startFlowFromWebhook: new StartFlowFromWebhook({
        triggers: flowTriggers,
        crypto: nodeWebhookCrypto,
        startUnattendedRun,
        auditLogger: deps.auditLogger,
        now: () => new Date(),
      }),
    },
  };
};
