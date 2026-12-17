import type { NewStageReceipt, StageReceipt, StageReceiptKey } from "../entities/stage-receipt";
import type { Result } from "../result";

// Receipts of (document, stage) units that have run (ADR-072 §4). A later run
// asks for a match before doing a unit, and writes one after.
export interface IStageReceiptRepository {
  // The newest receipt whose document hash, stage, config digest and model all
  // match, or null when the unit has never run under these conditions.
  findMatching(key: StageReceiptKey): Promise<Result<StageReceipt | null>>;
  record(receipt: NewStageReceipt): Promise<Result<StageReceipt>>;
  listByRun(runId: string): Promise<Result<StageReceipt[]>>;
}
