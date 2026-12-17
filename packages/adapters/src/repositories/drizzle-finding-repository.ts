import {
  domainError,
  err,
  ok,
  type Finding,
  type IFindingRepository,
  type NewFinding,
  type Result,
} from "@wayfinder/domain";
import { eq } from "drizzle-orm";
import type { Database } from "../db/client";
import { app_extraction_findings } from "../db/schema/analyse";

type FindingRow = typeof app_extraction_findings.$inferSelect;

export const toFindingInsert = (
  runId: string,
  finding: NewFinding,
): typeof app_extraction_findings.$inferInsert => ({
  run_id: runId,
  kind: finding.kind,
  statement: finding.statement,
  record_ids: finding.recordIds,
  evidence: finding.evidence,
  computed_basis: finding.computedBasis,
  coverage: finding.coverage,
});

export const toFinding = (row: FindingRow): Finding => ({
  id: row.id,
  runId: row.run_id,
  kind: row.kind,
  statement: row.statement,
  recordIds: row.record_ids,
  evidence: row.evidence,
  computedBasis: row.computed_basis,
  coverage: row.coverage,
  createdAt: new Date(row.created_at),
  updatedAt: new Date(row.updated_at),
});

export class DrizzleFindingRepository implements IFindingRepository {
  constructor(private readonly db: Database) {}

  async replaceForRun(runId: string, findings: NewFinding[]): Promise<Result<Finding[]>> {
    try {
      const startedAt = Date.now();
      const rows = await this.db.transaction(async (transaction) => {
        await transaction
          .delete(app_extraction_findings)
          .where(eq(app_extraction_findings.run_id, runId));
        if (findings.length === 0) return [];
        return (
          transaction
            .insert(app_extraction_findings)
            // One statement stamps every row alike, so each gets its own millisecond
            // to keep the stage's ranking when the findings are listed.
            .values(
              findings.map((finding, index) => ({
                ...toFindingInsert(runId, finding),
                created_at: new Date(startedAt + index),
              })),
            )
            .returning()
        );
      });
      return ok(rows.map(toFinding));
    } catch (cause) {
      return err(domainError("INFRA_FAILURE", "Failed to save the run's findings.", cause));
    }
  }

  async listByRun(runId: string): Promise<Result<Finding[]>> {
    try {
      const rows = await this.db
        .select()
        .from(app_extraction_findings)
        .where(eq(app_extraction_findings.run_id, runId))
        .orderBy(app_extraction_findings.created_at, app_extraction_findings.id);
      return ok(rows.map(toFinding));
    } catch (cause) {
      return err(domainError("INFRA_FAILURE", "Failed to list the run's findings.", cause));
    }
  }
}
