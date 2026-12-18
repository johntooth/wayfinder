import type { NewSessionHandoff, SessionHandoff, SessionHandoffUpdate } from "../entities/session-handoff";
import type { Result } from "../result";

export interface ISessionHandoffRepository {
  create(input: NewSessionHandoff): Promise<Result<SessionHandoff>>;
  update(id: string, patch: SessionHandoffUpdate): Promise<Result<SessionHandoff>>;
  findById(id: string): Promise<Result<SessionHandoff | null>>;
  // The handoffs a source session's step has already made, so a re-run of the
  // step does not start the same flow twice.
  listBySourceNode(fromSessionId: string, fromNodeId: string): Promise<Result<SessionHandoff[]>>;
  // Every handoff the session sent or received, oldest first.
  listForSession(sessionId: string): Promise<Result<SessionHandoff[]>>;
  listByCase(caseId: string): Promise<Result<SessionHandoff[]>>;
}
