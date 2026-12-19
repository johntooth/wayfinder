import { SCHEDULER_JOB_NAME } from "../../../packages/adapters/src/scheduling/scheduler-worker";
import { getContainer } from "./container.js";
import { runTick, type TickOutcome } from "./tick.js";

// The scheduler runs inside the API now, so there is no web endpoint for
// EventBridge to POST. A scheduled invocation fires the same worker tick the
// long-lived process runs on an interval.
export const handler = (): Promise<TickOutcome> => {
  const container = getContainer();
  return runTick(container, SCHEDULER_JOB_NAME, container.schedulerWorkers);
};
