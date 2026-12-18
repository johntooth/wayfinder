import {
  contributionSlotsOfSnapshot,
  err,
  expiredJoinSlots,
  ok,
  slotStatusesOf,
  type IClock,
  type IFlowVersionRepository,
  type IScheduleRepository,
  type ISessionHandoffRepository,
  type ISessionRepository,
  type Result,
  type SlotStatus,
} from "@wayfinder/domain";

export interface LoadSlotStatusesDependencies {
  sessions: Pick<ISessionRepository, "findById">;
  flowVersions: Pick<IFlowVersionRepository, "getById">;
  handoffs: Pick<ISessionHandoffRepository, "listByCase">;
  schedules: Pick<IScheduleRepository, "listForSession">;
  clock: IClock;
}

// How each contribution slot of a session's pinned flow version stands, derived
// from the case's handoff rows and the session's deadline schedules (ADR-076 §3).
// Empty for a session outside a case or on a flow with no slots.
export class LoadSlotStatuses {
  constructor(private readonly dependencies: LoadSlotStatusesDependencies) {}

  async execute(sessionId: string): Promise<Result<SlotStatus[]>> {
    const session = await this.dependencies.sessions.findById(sessionId);
    if (session.error) return err(session.error);
    if (!session.data?.caseId || !session.data.flowVersionId) return ok([]);

    const version = await this.dependencies.flowVersions.getById(session.data.flowVersionId);
    if (version.error) return err(version.error);
    const slots = version.data ? contributionSlotsOfSnapshot(version.data.snapshot) : [];
    if (slots.length === 0) return ok([]);

    const [rows, schedules] = await Promise.all([
      this.dependencies.handoffs.listByCase(session.data.caseId),
      this.dependencies.schedules.listForSession(sessionId),
    ]);
    if (rows.error) return err(rows.error);
    if (schedules.error) return err(schedules.error);

    return ok(
      slotStatusesOf(
        slots,
        rows.data.filter((handoff) => handoff.toSessionId === sessionId),
        expiredJoinSlots(schedules.data, this.dependencies.clock.now()),
      ),
    );
  }
}
