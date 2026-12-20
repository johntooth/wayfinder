import { describe, expect, it, vi } from "vitest";
import { ok, err, domainError } from "@wayfinder/domain";

const { fireDueSchedulesExecute, resumeStalledExecute, errorLog } = vi.hoisted(() => ({
  fireDueSchedulesExecute: vi.fn(),
  resumeStalledExecute: vi.fn(),
  errorLog: vi.fn(),
}));

vi.mock("@wayfinder/application", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  FireDueSchedules: class {
    execute = fireDueSchedulesExecute;
  },
  ResumeStalledRuns: class {
    execute = resumeStalledExecute;
  },
  PollA2aTasks: class {
    execute = async () => ok(undefined);
  },
  SettleAnalyseRuns: class {
    execute = async () => ok(undefined);
  },
}));
vi.mock("~api/lib/scheduler/scheduled-session-fire-handler", () => ({ ScheduledSessionFireHandler: class {} }));
vi.mock("~api/lib/automation/unattended-runs", () => ({ kickUnattendedRun: vi.fn() }));
vi.mock("~api/lib/automation/event-watches", () => ({
  buildPollDueWatches: () => ({ execute: async () => ok(undefined) }),
}));

import { InProcessTickFirer } from "./scheduler-tick";

const containerStub = () =>
  ({
    env: { SCHEDULER_BATCH_SIZE: 50 },
    repos: { schedules: {}, scheduleRuns: {}, unattendedRuns: {}, sessions: {}, extractionRuns: {}, flowVersions: {} },
    services: { errorLogger: { log: errorLog }, a2aTaskClient: {} },
    useCases: { isFeatureEnabled: { execute: async () => ok(false) } },
  }) as never;

describe("InProcessTickFirer", () => {
  it("fires the due schedules and returns what they produced", async () => {
    fireDueSchedulesExecute.mockResolvedValue(ok({ fired: 2 }));
    resumeStalledExecute.mockResolvedValue(ok(undefined));
    const firer = new InProcessTickFirer(() => containerStub());

    const result = await firer.execute();

    expect(result.data).toEqual({ fired: 2 });
  });

  it("logs the failure and returns the error when firing fails", async () => {
    fireDueSchedulesExecute.mockResolvedValue(err(domainError("INFRA_FAILURE", "db down")));
    const firer = new InProcessTickFirer(() => containerStub());

    const result = await firer.execute();

    expect(result.error?.code).toBe("INFRA_FAILURE");
    expect(errorLog).toHaveBeenCalledWith(expect.objectContaining({ message: "Scheduler tick failed: db down" }));
  });

  it("keeps ticking when sweeping stalled runs fails", async () => {
    fireDueSchedulesExecute.mockResolvedValue(ok({ fired: 0 }));
    resumeStalledExecute.mockResolvedValue(err(domainError("INFRA_FAILURE", "sweep failed")));
    const firer = new InProcessTickFirer(() => containerStub());

    const result = await firer.execute();

    expect(result.data).toEqual({ fired: 0 });
    expect(errorLog).toHaveBeenCalledWith(
      expect.objectContaining({ message: "Resuming stalled unattended runs failed: sweep failed" }),
    );
  });
});
