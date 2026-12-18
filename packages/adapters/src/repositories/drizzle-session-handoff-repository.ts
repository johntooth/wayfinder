import {
  domainError,
  err,
  ok,
  type ISessionHandoffRepository,
  type NewSessionHandoff,
  type Result,
  type SessionHandoff,
  type SessionHandoffUpdate,
} from "@wayfinder/domain";
import { and, asc, eq, or } from "drizzle-orm";
import type { Database } from "../db/client";
import { app_session_handoffs } from "../db/schema/handoff";

type HandoffRow = typeof app_session_handoffs.$inferSelect;

const toHandoff = (row: HandoffRow): SessionHandoff => ({
  id: row.id,
  caseId: row.case_id,
  fromSessionId: row.from_session_id,
  fromNodeId: row.from_node_id,
  toSessionId: row.to_session_id ?? null,
  toFlowId: row.to_flow_id,
  toFlowVersionId: row.to_flow_version_id ?? null,
  slot: row.slot ?? null,
  mode: row.mode,
  inputs: row.inputs,
  inputsSha256: row.inputs_sha256,
  status: row.status,
  result: row.result ?? null,
  resultSha256: row.result_sha256 ?? null,
  carriedDocuments: row.carried_documents,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

// postgres-js reports the SQLSTATE on the error, which drizzle may wrap as the cause.
export const isUniqueViolation = (error: unknown): boolean => {
  const code = (candidate: unknown): unknown =>
    typeof candidate === "object" && candidate !== null ? (candidate as { code?: unknown }).code : undefined;
  const cause = typeof error === "object" && error !== null ? (error as { cause?: unknown }).cause : undefined;
  return code(error) === "23505" || code(cause) === "23505";
};

const failed = (message: string, cause: unknown) => err(domainError("INFRA_FAILURE", message, cause));

export class DrizzleSessionHandoffRepository implements ISessionHandoffRepository {
  constructor(private readonly db: Database) {}

  async create(input: NewSessionHandoff): Promise<Result<SessionHandoff>> {
    try {
      const [row] = await this.db
        .insert(app_session_handoffs)
        .values({
          id: input.id,
          case_id: input.caseId,
          from_session_id: input.fromSessionId,
          from_node_id: input.fromNodeId,
          to_flow_id: input.toFlowId,
          to_flow_version_id: input.toFlowVersionId,
          slot: input.slot ?? null,
          mode: input.mode,
          inputs: input.inputs,
          inputs_sha256: input.inputsSha256,
        })
        .returning();
      if (!row) return err(domainError("INFRA_FAILURE", "Handoff insert returned no row."));
      return ok(toHandoff(row));
    } catch (cause) {
      if (isUniqueViolation(cause)) {
        return err(domainError("CONFLICT", "That contribution slot already holds a contribution.", cause));
      }
      return failed("Failed to record the handoff.", cause);
    }
  }

  async update(id: string, patch: SessionHandoffUpdate): Promise<Result<SessionHandoff>> {
    try {
      const [row] = await this.db
        .update(app_session_handoffs)
        .set({
          ...(patch.toSessionId !== undefined ? { to_session_id: patch.toSessionId } : {}),
          ...(patch.status !== undefined ? { status: patch.status } : {}),
          ...(patch.carriedDocuments !== undefined ? { carried_documents: patch.carriedDocuments } : {}),
          ...(patch.result !== undefined ? { result: patch.result } : {}),
          ...(patch.resultSha256 !== undefined ? { result_sha256: patch.resultSha256 } : {}),
          updated_at: new Date(),
        })
        .where(eq(app_session_handoffs.id, id))
        .returning();
      if (!row) return err(domainError("NOT_FOUND", `Handoff ${id} not found.`));
      return ok(toHandoff(row));
    } catch (cause) {
      return failed("Failed to update the handoff.", cause);
    }
  }

  async findById(id: string): Promise<Result<SessionHandoff | null>> {
    try {
      const [row] = await this.db
        .select()
        .from(app_session_handoffs)
        .where(eq(app_session_handoffs.id, id))
        .limit(1);
      return ok(row ? toHandoff(row) : null);
    } catch (cause) {
      return failed("Failed to load the handoff.", cause);
    }
  }

  async listBySourceNode(fromSessionId: string, fromNodeId: string): Promise<Result<SessionHandoff[]>> {
    try {
      const rows = await this.db
        .select()
        .from(app_session_handoffs)
        .where(
          and(
            eq(app_session_handoffs.from_session_id, fromSessionId),
            eq(app_session_handoffs.from_node_id, fromNodeId),
          ),
        )
        .orderBy(asc(app_session_handoffs.created_at));
      return ok(rows.map(toHandoff));
    } catch (cause) {
      return failed("Failed to list the step's handoffs.", cause);
    }
  }

  async listForSession(sessionId: string): Promise<Result<SessionHandoff[]>> {
    try {
      const rows = await this.db
        .select()
        .from(app_session_handoffs)
        .where(
          or(
            eq(app_session_handoffs.from_session_id, sessionId),
            eq(app_session_handoffs.to_session_id, sessionId),
          ),
        )
        .orderBy(asc(app_session_handoffs.created_at));
      return ok(rows.map(toHandoff));
    } catch (cause) {
      return failed("Failed to list the session's handoffs.", cause);
    }
  }

  async listByCase(caseId: string): Promise<Result<SessionHandoff[]>> {
    try {
      const rows = await this.db
        .select()
        .from(app_session_handoffs)
        .where(eq(app_session_handoffs.case_id, caseId))
        .orderBy(asc(app_session_handoffs.created_at));
      return ok(rows.map(toHandoff));
    } catch (cause) {
      return failed("Failed to list the case's handoffs.", cause);
    }
  }
}
