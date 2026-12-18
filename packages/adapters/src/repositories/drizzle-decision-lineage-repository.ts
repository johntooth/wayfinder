import {
  domainError,
  err,
  ok,
  type IDecisionLineageRepository,
  type Result,
} from "@wayfinder/domain";
import { sql, type SQL } from "drizzle-orm";
import type { Database } from "../db/client";

// Every session a decided approval's frozen lineage names. Only a decision that
// followed a handoff carries a lineage, so records without one contribute
// nothing and keep today's retention. The CASE keeps a malformed value from
// failing the whole sweep: jsonb_array_elements raises on a non-array.
export const buildProtectedLineageSessionsStatement = (): SQL => sql`
  SELECT DISTINCT entry->>'id' AS session_id
  FROM app_session_approvals,
    jsonb_array_elements(
      CASE
        WHEN jsonb_typeof(record_snapshot->'lineage'->'sessions') = 'array'
          THEN record_snapshot->'lineage'->'sessions'
        ELSE '[]'::jsonb
      END
    ) AS entry
  WHERE status <> 'pending'
    AND entry->>'id' IS NOT NULL
`;

export class DrizzleDecisionLineageRepository implements IDecisionLineageRepository {
  constructor(private readonly db: Database) {}

  async listProtectedSessionIds(): Promise<Result<string[]>> {
    try {
      const rows = (await this.db.execute(buildProtectedLineageSessionsStatement())) as unknown as Array<{
        session_id: string;
      }>;
      return ok(rows.map((row) => row.session_id));
    } catch (cause) {
      return err(domainError("INFRA_FAILURE", "Failed to list sessions protected by decision lineage.", cause));
    }
  }
}
