import { domainError, err, ok, type Case, type ICaseRepository, type NewCase, type Result } from "@wayfinder/domain";
import { eq } from "drizzle-orm";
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

  async findById(id: string): Promise<Result<Case | null>> {
    try {
      const [row] = await this.db.select().from(app_cases).where(eq(app_cases.id, id)).limit(1);
      return ok(row ? toCase(row) : null);
    } catch (cause) {
      return err(domainError("INFRA_FAILURE", "Failed to load the case.", cause));
    }
  }
}
