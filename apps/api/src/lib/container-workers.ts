import {
  buildRetentionPolicies,
  type IAuditLogger,
  type IFeatureFlagRepository,
  type IFlowNodeRepository,
  type IJobRepository,
  type ILanguageModel,
  type ILegalHoldRepository,
  type ILogger,
  type ISessionMessageRepository,
  type ISessionRepository,
} from "@wayfinder/domain";
import {
  ApplyRetentionPolicies,
  CaptureSessionObservations,
  DistilFlowLessons,
  FlagGatedFlowMemorySweep,
  IsFeatureEnabled,
  SweepFlowMemory,
  SweepTestSessions,
  type AdvanceBatchRuns,
  type ExecuteQueuedMcpCalls,
} from "@wayfinder/application";
import {
  AiLessonDistiller,
  DrizzleAnalyticsRepository,
  DrizzleApprovalRepository,
  DrizzleDecisionLineageRepository,
  DrizzleFlowLessonRepository,
  DrizzleFlowObservationRepository,
  DrizzleRetentionRepository,
  ExtractionWorker,
  FlowMemoryWorker,
  McpCallWorker,
  RetentionWorker,
  SchedulerWorker,
  SystemClock,
  type DueScheduleFirer,
  type Database,
} from "@wayfinder/adapters";
import type { ServerEnv } from "./env";

interface WorkerDependencies {
  readonly env: ServerEnv;
  readonly db: Database;
  readonly logger: ILogger;
  readonly jobRepo: IJobRepository;
  readonly legalHolds: ILegalHoldRepository;
  readonly featureFlags: IFeatureFlagRepository;
  readonly sessions: ISessionRepository;
  readonly sessionMessages: ISessionMessageRepository;
  readonly flowNodes: IFlowNodeRepository;
  readonly auditLogger: IAuditLogger;
  readonly languageModel: ILanguageModel;
  readonly advanceBatchRuns: AdvanceBatchRuns;
  readonly executeQueuedMcpCalls: ExecuteQueuedMcpCalls;
  readonly tickFirer: DueScheduleFirer;
}

// The background pollers that used to be the whole of apps/api. Each is built
// only when its env toggle asks for it; `startWorkers` decides whether to run
// them. They share the process's one database pool and adapters, so nothing here
// opens a second connection (ADR-079 §1).
export const buildWorkers = ({
  env,
  db,
  logger,
  jobRepo,
  legalHolds,
  featureFlags,
  sessions,
  sessionMessages,
  flowNodes,
  auditLogger,
  languageModel,
  advanceBatchRuns,
  executeQueuedMcpCalls,
  tickFirer,
}: WorkerDependencies) => {
  // One worker per configured slot; the SKIP LOCKED claim keeps their batches
  // disjoint, so running several simply drains the queue faster (ADR-019).
  const schedulerWorkers = Array.from(
    { length: env.SCHEDULER_WORKER_COUNT },
    () => new SchedulerWorker(tickFirer, jobRepo, logger, { tickIntervalMs: env.SCHEDULER_TICK_MS }),
  );

  // Retention sweep (scaling wall #9): a slow background worker that prunes the
  // unbounded-growth tables. Windows come from env, with audit and conversation
  // history defaulting to keep-forever.
  const applyRetentionPolicies = new ApplyRetentionPolicies(
    new DrizzleRetentionRepository(db),
    buildRetentionPolicies({
      aiUsageEventsDays: env.RETENTION_USAGE_EVENTS_DAYS,
      appSessionMessagesDays: env.RETENTION_SESSION_MESSAGES_DAYS,
      coreAuditLogDays: env.RETENTION_AUDIT_LOG_DAYS,
      appErrorLogDays: env.RETENTION_ERROR_LOG_DAYS,
      appNotificationLogDays: env.RETENTION_NOTIFICATION_LOG_DAYS,
      appExtractionRunsDays: env.RETENTION_EXTRACTION_RUNS_DAYS,
      aiFlowObservationsDays: env.RETENTION_FLOW_OBSERVATIONS_DAYS,
    }),
    new SystemClock(),
    legalHolds,
    new DrizzleDecisionLineageRepository(db),
    {
      batchSize: env.RETENTION_BATCH_SIZE,
      maxBatchesPerTarget: env.RETENTION_MAX_BATCHES_PER_TARGET,
    },
  );
  const sweepTestSessions = new SweepTestSessions(sessions, legalHolds);

  // Both sweeps ride the one retention worker rather than registering a second
  // job: they run on the same daily cadence, and a 30-day window does not need
  // its own poller. A failure in either must not strand the other.
  const retentionSweeper = {
    execute: async () => {
      const policies = await applyRetentionPolicies.execute();
      const testSessions = await sweepTestSessions.execute();
      if (policies.error) return policies;
      return testSessions;
    },
  };
  const retentionWorkers = env.RETENTION_ENABLED
    ? [new RetentionWorker(retentionSweeper, jobRepo, logger, { tickIntervalMs: env.RETENTION_TICK_MS })]
    : [];

  // Flow memory (ADR-057): capture from sessions that finished since the last
  // successful run, then distil the flows that now carry enough evidence. Off by
  // default, so an upgrade never starts spending model calls unasked: it needs
  // both FLOW_MEMORY_ENABLED and the flow_memory flag.
  const flowObservations = new DrizzleFlowObservationRepository(db);
  const flowMemorySweeper = new SweepFlowMemory(
    sessions,
    flowObservations,
    new CaptureSessionObservations(
      sessions,
      sessionMessages,
      new DrizzleApprovalRepository(db),
      new DrizzleAnalyticsRepository(db),
      flowObservations,
    ),
    new DistilFlowLessons(
      flowObservations,
      new DrizzleFlowLessonRepository(db),
      new AiLessonDistiller(languageModel),
      flowNodes,
      auditLogger,
    ),
  );
  const flowMemoryWorkers = env.FLOW_MEMORY_ENABLED
    ? [
        new FlowMemoryWorker(
          new FlagGatedFlowMemorySweep(new IsFeatureEnabled(featureFlags), flowMemorySweeper),
          jobRepo,
          logger,
          {
            tickIntervalMs: env.FLOW_MEMORY_TICK_MS,
            evidenceThreshold: env.FLOW_MEMORY_EVIDENCE_THRESHOLD,
          },
        ),
      ]
    : [];

  // Extraction batch engine (ADR-033 §6): advances every claimable run one batch
  // per tick, in-process with the decorated model so usage metering and spend caps
  // apply automatically.
  const extractionWorkers = env.EXTRACTION_WORKER_ENABLED
    ? [new ExtractionWorker(advanceBatchRuns, jobRepo, logger, { tickIntervalMs: env.EXTRACTION_TICK_MS })]
    : [];

  // Queued MCP node calls (ADR-062 §3).
  const mcpCallWorkers = env.MCP_CALL_WORKER_ENABLED
    ? [
        new McpCallWorker(executeQueuedMcpCalls, jobRepo, logger, {
          tickIntervalMs: env.MCP_CALL_TICK_MS,
          maxInFlight: env.MCP_CALL_MAX_IN_FLIGHT,
        }),
      ]
    : [];

  return { schedulerWorkers, retentionWorkers, flowMemoryWorkers, extractionWorkers, mcpCallWorkers };
};
