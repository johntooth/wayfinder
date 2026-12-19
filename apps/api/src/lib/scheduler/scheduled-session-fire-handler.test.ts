import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionSchedule } from "@wayfinder/domain";

const kickUnattendedRun = vi.hoisted(() => vi.fn());
vi.mock("~api/lib/automation/unattended-runs", () => ({ continueRunAtNode: vi.fn(), kickUnattendedRun }));
vi.mock("@wayfinder/adapters", () => ({ recordTokenUsage: vi.fn(), resolveModel: vi.fn() }));

import { ScheduledSessionFireHandler } from "./scheduled-session-fire-handler";

const schedule = (payload: Record<string, unknown>) =>
  ({ id: "s1", sessionId: "session-1", nodeId: "entry", payload }) as unknown as SessionSchedule;

describe("ScheduledSessionFireHandler — join deadlines", () => {
  beforeEach(() => kickUnattendedRun.mockClear());

  it("wakes the held session so its join can release without the missing slot", async () => {
    const getSession = vi.fn();
    const handler = new ScheduledSessionFireHandler({ useCases: { getSession: { execute: getSession } } } as never);

    const result = await handler.fire(schedule({ joinDeadlineSlot: "legal" }));

    expect(result.error).toBeUndefined();
    expect(kickUnattendedRun).toHaveBeenCalledWith(expect.anything(), { sessionId: "session-1" });
    expect(getSession).not.toHaveBeenCalled();
  });
});
