import {
  domainError,
  err,
  ok,
  type ISessionRepository,
  type PendingExecutions,
  type Result,
  type Session,
  type SessionUpdate,
} from "@wayfinder/domain";

export type SessionExtras = Pick<
  SessionUpdate,
  "status" | "currentNodeId" | "graphCheckpoint" | "runError" | "awaitingConfirmationNodeId"
>;

// The pending-executions blob is read-modify-written by concurrent auto/MCP
// dispatches and callbacks, so every write is optimistically versioned and
// reloads once on a lost race (scaling wall #3). Each attempt re-reads the
// session and hands the latest blob to `change`, so no writer restores a stale
// snapshot over another's entry. `change` returns null when there is nothing left
// to do; no write is made and the result is null.
export const updatePendingExecutions = async (
  sessions: ISessionRepository,
  sessionId: string,
  change: (pending: PendingExecutions) => PendingExecutions | null,
  extras: SessionExtras = {},
): Promise<Result<Session | null>> => {
  let lastError = domainError("CONFLICT", "Session was modified concurrently.");
  for (let attempt = 0; attempt < 2; attempt++) {
    const sessionResult = await sessions.findById(sessionId);
    if (sessionResult.error) return sessionResult;
    if (!sessionResult.data) return err(domainError("NOT_FOUND", "Session not found."));
    const session = sessionResult.data;
    const pendingExecutions = change({ ...session.pendingExecutions });
    if (!pendingExecutions) return ok(null);

    const updated = await sessions.update(sessionId, {
      ...extras,
      pendingExecutions,
      expectedVersion: session.version,
    });
    if (!updated.error) return updated;
    if (updated.error.code !== "CONFLICT") return updated;
    lastError = updated.error;
  }
  return err(lastError);
};

// Null when the entry is already gone: whoever removed it settled the step, so
// of two deliveries of one result only the first gets to apply it.
export const withoutEntry =
  (correlationId: string) =>
  (pending: PendingExecutions): PendingExecutions | null => {
    if (!pending[correlationId]) return null;
    const remaining = { ...pending };
    delete remaining[correlationId];
    return remaining;
  };
