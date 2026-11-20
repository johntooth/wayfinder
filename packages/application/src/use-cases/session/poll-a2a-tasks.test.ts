import { describe, expect, it, vi } from "vitest";
import { domainError, err, ok, type A2aTaskOutcome, type IA2aTaskClient, type PendingA2aTask } from "@wayfinder/domain";
import { PollA2aTasks, type A2aStepResult } from "./poll-a2a-tasks";

const pendingTask = (taskId: string, deadlineAt = "2026-01-01T01:00:00.000Z"): PendingA2aTask => ({
  sessionId: `sess-${taskId}`,
  correlationId: `corr-${taskId}`,
  nodeId: "node-1",
  task: { endpoint: "https://agents.example.com/a2a", protocolVersion: "1.0", taskId, deadlineAt },
});

const setUp = (pending: PendingA2aTask[], outcomes: Record<string, ReturnType<typeof ok<A2aTaskOutcome>> | ReturnType<typeof err>>) => {
  const applied: A2aStepResult[] = [];
  const client: IA2aTaskClient = {
    getTask: vi.fn(async (handle) => outcomes[handle.taskId]!),
    cancelTask: vi.fn(async () => undefined),
  };
  const poll = new PollA2aTasks({
    source: { listPendingA2aTasks: vi.fn(async () => ok(pending)) },
    client,
    apply: async (result) => {
      applied.push(result);
    },
    now: () => new Date("2026-01-01T00:30:00.000Z"),
  });
  return { poll, client, applied };
};

describe("PollA2aTasks", () => {
  it("applies finished tasks and leaves running ones", async () => {
    const { poll, applied } = setUp([pendingTask("done"), pendingTask("busy")], {
      done: ok({ status: "completed", data: { in_stock: "Yes" }, message: "Two left." }),
      busy: ok({ status: "running" }),
    });

    const result = await poll.execute({ limit: 20 });

    expect(result.data).toEqual({ checked: 2, finished: 1, unreachable: 0 });
    expect(applied).toEqual([
      { sessionId: "sess-done", correlationId: "corr-done", nodeId: "node-1", status: "completed", data: { in_stock: "Yes" }, message: "Two left." },
    ]);
  });

  it("cancels and fails a task past its deadline, reached or not", async () => {
    const late = "2026-01-01T00:10:00.000Z";
    const { poll, client, applied } = setUp([pendingTask("slow", late), pendingTask("silent", late)], {
      slow: ok({ status: "running" }),
      silent: err(domainError("INFRA_FAILURE", "unreachable")),
    });

    const result = await poll.execute({ limit: 20 });

    expect(result.data).toEqual({ checked: 2, finished: 2, unreachable: 1 });
    expect(client.cancelTask).toHaveBeenCalledTimes(2);
    expect(applied.map((entry) => entry.status)).toEqual(["failed", "failed"]);
  });

  it("asks again next time when an agent cannot be reached before its deadline", async () => {
    const { poll, applied } = setUp([pendingTask("away")], { away: err(domainError("INFRA_FAILURE", "unreachable")) });

    expect((await poll.execute({ limit: 20 })).data).toEqual({ checked: 1, finished: 0, unreachable: 1 });
    expect(applied).toEqual([]);
  });
});
