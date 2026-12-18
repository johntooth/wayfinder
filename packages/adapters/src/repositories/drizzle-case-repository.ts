import { domainError, err, ok, type Case, type ICaseRepository, type NewCase, type Result } from "@wayfinder/domain";
import { eq, sql, type SQL } from "drizzle-orm";
import type { Database } from "../db/client";
import { app_cases } from "../db/schema/wayfinder";

type CaseRow = typeof app_cases.$inferSelect;

const toCase = (row: CaseRow): Case => ({
  id: row.id,
  rootSessionId: row.root_session_id ?? null,
  title: row.title ?? null,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

// FOR NO KEY UPDATE rather than FOR UPDATE: the sessions and handoffs written
// while the lock is held reference this row, and a foreign-key check takes a
// KEY SHARE lock on it that a plain FOR UPDATE would make the lock holder wait
// on from its own connection.
export const buildCaseLockStatement = (caseId: string): SQL =>
  sql`SELECT ${app_cases.id} FROM ${app_cases} WHERE ${app_cases.id} = ${caseId} FOR NO KEY UPDATE`;

export class DrizzleCaseRepository implements ICaseRepository {
  constructor(private readonly db: Database) {}

  async create(input: NewCase): Promise<Result<Case>> {
    try {
      const [row] = await this.db
        .insert(app_cases)
        .values({ root_session_id: input.rootSessionId, title: input.title })
        .returning();
      if (!row) return err(domainError("INFRA_FAILURE", "Case insert returned no row."));
      return ok(toCase(row));
    } catch (cause) {
      return err(domainError("INFRA_FAILURE", "Failed to create the case.", cause));
    }
  }

  async withLock<Value>(caseId: string, action: () => Promise<Result<Value>>): Promise<Result<Value>> {
    try {
      return await this.db.transaction(async (transaction) => {
        const locked = (await transaction.execute(buildCaseLockStatement(caseId))) as unknown as unknown[];
        if (locked.length === 0) return err(domainError("NOT_FOUND", `Case ${caseId} not found.`));
        return action();
      });
    } catch (cause) {
      return err(domainError("INFRA_FAILURE", "Failed to serialise on the case.", cause));
    }
  }

  async findById(id: string): Promise<Result<Case | null>> {
    try {
      const [row] = await this.db.select().from(app_cases).where(eq(app_cases.id, id)).limit(1);
      return ok(row ? toCase(row) : null);
    } catch (cause) {
      return err(domainError("INFRA_FAILURE", "Failed to load the case.", cause));
    }
  }
}
