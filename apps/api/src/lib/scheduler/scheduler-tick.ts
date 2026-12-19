import { FireDueSchedules, PollA2aTasks, ResumeStalledRuns, SettleAnalyseRuns } from "@wayfinder/application";
import { SystemClock, type DueScheduleFirer } from "@wayfinder/adapters";
import type { Result } from "@wayfinder/domain";
import type { Container } from "~api/lib/container";
import { ScheduledSessionFireHandler } from "~api/lib/scheduler/scheduled-session-fire-handler";
import { kickUnattendedRun } from "~api/lib/automation/unattended-runs";
import { buildPollDueWatches } from "~api/lib/automation/event-watches";
import { applyAgentStepResult } from "~api/lib/automation/agent-step-result";

// An unattended run untouched this long on a step the driver runs alone has lost
// its hook (a callback, a crash); the sweep drives it on (ADR-065 §2).
const STALLED_RUN_AFTER_MS = 60_000;
const STALLED_RUNS_PER_TICK = 20;
const WATCHES_PER_TICK = 20;
const A2A_TASKS_PER_TICK = 20;
const ANALYSE_RUNS_PER_TICK = 20;

const logTickError = (container: Container, message: string, errorCode: string) =>
  container.services.errorLogger.log({
    level: "error",
    message,
    stack: null,
    page: "scheduler/tick",
    metadata: { errorCode },
  });

// With the flag off nothing is claimed; watches keep their state and pick up
// where they left off when it is turned back on (ADR-063 §8).
const pollEventWatches = async (container: Container): Promise<void> => {
  const enabled = await container.useCases.isFeatureEnabled.execute("event_watch");
  if (enabled.error || !enabled.data) return;
  const polled = await buildPollDueWatches(container).execute({ limit: WATCHES_PER_TICK });
  if (polled.error) await logTickError(container, `Polling event watches failed: ${polled.error.message}`, polled.error.code);
};

// Agent steps wait on an A2A task; each tick asks after the waiting ones and
// applies those that finished (or ran past their wait limit). It runs even with
// no agents listed: a task whose agent was removed then fails instead of waiting forever.
const pollA2aTasks = async (container: Container): Promise<void> => {
  const polled = await new PollA2aTasks({
    source: container.repos.sessions,
    client: container.services.a2aTaskClient,
    apply: async (result) => {
      const outcome = await applyAgentStepResult(container, result);
      if ("error" in outcome) {
        await logTickError(container, `Applying an agent step's result failed: ${outcome.error}`, "A2A_APPLY_FAILED");
      }
    },
    now: () => new Date(),
  }).execute({ limit: A2A_TASKS_PER_TICK });
  if (polled.error) await logTickError(container, `Polling A2A tasks failed: ${polled.error.message}`, polled.error.code);
};

// Analyse steps wait on a session run; each tick resumes the sessions whose run
// has settled (ADR-072 §1).
const settleAnalyseRuns = async (container: Container): Promise<void> => {
  const settled = await new SettleAnalyseRuns({
    source: container.repos.sessions,
    runs: container.repos.extractionRuns,
    flowVersions: container.repos.flowVersions,
    apply: async (result) => {
      const outcome = await applyAgentStepResult(container, result);
      if ("error" in outcome) {
        await logTickError(container, `Applying an analyse step's result failed: ${outcome.error}`, "ANALYSE_APPLY_FAILED");
      }
    },
  }).execute({ limit: ANALYSE_RUNS_PER_TICK });
  if (settled.error) {
    await logTickError(container, `Settling analyse runs failed: ${settled.error.message}`, settled.error.code);
  }
};

// One scheduler heartbeat tick. It claims due schedules, fires them (advancing the
// session + generating the next message), recurs/completes, and records each fire
// to the run log. It also sweeps stalled unattended runs and polls due event
// watches and agent steps' A2A tasks. Runs in this process, so no endpoint or
// shared secret stands between the heartbeat and the work (ADR-079 §1).
export class InProcessTickFirer implements DueScheduleFirer {
  // Resolved per tick: the container is still being built when the scheduler
  // worker is constructed inside it.
  constructor(private readonly resolveContainer: () => Container) {}

  async execute(): Promise<Result<unknown>> {
    const container = this.resolveContainer();

    const fireDueSchedules = new FireDueSchedules(
      container.repos.schedules,
      container.repos.scheduleRuns,
      new ScheduledSessionFireHandler(container),
      new SystemClock(),
      container.env.SCHEDULER_BATCH_SIZE,
    );

    const result = await fireDueSchedules.execute();
    if (result.error) {
      await container.services.errorLogger.log({
        level: "error",
        message: `Scheduler tick failed: ${result.error.message}`,
        stack: result.error.cause instanceof Error ? result.error.cause.stack ?? null : null,
        page: "scheduler/tick",
        metadata: { errorCode: result.error.code },
      });
      return result;
    }

    const resumed = await new ResumeStalledRuns({
      runs: container.repos.unattendedRuns,
      resume: (input) => kickUnattendedRun(container, input),
      now: () => new Date(),
    }).execute({ staleAfterMs: STALLED_RUN_AFTER_MS, limit: STALLED_RUNS_PER_TICK });
    if (resumed.error) {
      await logTickError(container, `Resuming stalled unattended runs failed: ${resumed.error.message}`, resumed.error.code);
    }
    await pollEventWatches(container);
    await pollA2aTasks(container);
    await settleAnalyseRuns(container);

    return result;
  }
}
