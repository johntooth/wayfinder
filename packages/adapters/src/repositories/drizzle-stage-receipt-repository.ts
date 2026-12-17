import {
  domainError,
  err,
  ok,
  type IStageReceiptRepository,
  type NewStageReceipt,
  type Result,
  type StageReceipt,
  type StageReceiptKey,
} from "@wayfinder/domain";
import { eq, sql, type SQL } from "drizzle-orm";
import type { Database } from "../db/client";
import { app_extraction_stage_receipts } from "../db/schema/analyse";

type ReceiptRow = typeof app_extraction_stage_receipts.$inferSelect;

const toReceipt = (row: ReceiptRow): StageReceipt => ({
  id: row.id,
  runId: row.run_id,
  documentId: row.document_id,
  stage: row.stage,
  sourceSha256: row.source_sha256,
  stageConfigDigest: row.stage_config_digest,
  model: row.model,
  outputDigest: row.output_digest,
  createdAt: new Date(row.created_at),
});

// Exported so the lookup's shape can be asserted without a database: all four
// parts of the key must match, and the newest receipt wins.
export const buildFindMatchingQuery = (key: StageReceiptKey): SQL => sql`
  SELECT * FROM ${app_extraction_stage_receipts}
  WHERE ${app_extraction_stage_receipts.source_sha256} = ${key.sourceSha256}
    AND ${app_extraction_stage_receipts.stage} = ${key.stage}
    AND ${app_extraction_stage_receipts.stage_config_digest} = ${key.stageConfigDigest}
    AND ${app_extraction_stage_receipts.model} = ${key.model}
  ORDER BY ${app_extraction_stage_receipts.created_at} DESC
  LIMIT 1
`;

export class DrizzleStageReceiptRepository implements IStageReceiptRepository {
  constructor(private readonly db: Database) {}

  async findMatching(key: StageReceiptKey): Promise<Result<StageReceipt | null>> {
    try {
      const rows = (await this.db.execute(
        buildFindMatchingQuery(key),
      )) as unknown as ReceiptRow[];
      return ok(rows[0] ? toReceipt(rows[0]) : null);
    } catch (cause) {
      return err(domainError("INFRA_FAILURE", "Failed to look up a stage receipt.", cause));
    }
  }

  async record(receipt: NewStageReceipt): Promise<Result<StageReceipt>> {
    try {
      const [row] = await this.db
        .insert(app_extraction_stage_receipts)
        .values({
          run_id: receipt.runId,
          document_id: receipt.documentId,
          stage: receipt.stage,
          source_sha256: receipt.sourceSha256,
          stage_config_digest: receipt.stageConfigDigest,
          model: receipt.model,
          output_digest: receipt.outputDigest,
        })
        .returning();
      return ok(toReceipt(row!));
    } catch (cause) {
      return err(domainError("INFRA_FAILURE", "Failed to record a stage receipt.", cause));
    }
  }

  async listByRun(runId: string): Promise<Result<StageReceipt[]>> {
    try {
      const rows = await this.db
        .select()
        .from(app_extraction_stage_receipts)
        .where(eq(app_extraction_stage_receipts.run_id, runId))
        .orderBy(app_extraction_stage_receipts.created_at);
      return ok(rows.map(toReceipt));
    } catch (cause) {
      return err(domainError("INFRA_FAILURE", "Failed to list stage receipts.", cause));
    }
  }
}
