import {
  ok,
  type ExtractionRun,
  type IObjectStorage,
  type ISpreadsheetWriter,
  type Result,
  type StageCounts,
} from "@wayfinder/domain";
import { evidenceTableSheets } from "./analyse-evidence-table";
import type { GetAnalyseResult } from "./analyse-result";

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

// One slot per run: a correction replaces the table, so the download is always
// the verdicts as they currently stand.
export const evidenceTableKey = (runId: string): string => `extraction-runs/${runId}/outputs/evidence-table.xlsx`;

// Writes an analyse run's evidence table as a workbook (ADR-073). It is the
// work of the `summary` stage, and is written again whenever a verdict is
// corrected so the document never disagrees with the screen.
export class WriteEvidenceTable {
  constructor(
    private readonly results: Pick<GetAnalyseResult, "forRun">,
    private readonly spreadsheetWriter: ISpreadsheetWriter,
    private readonly storage: Pick<IObjectStorage, "put">,
  ) {}

  async write(run: ExtractionRun): Promise<Result<void>> {
    const result = await this.results.forRun(run);
    if (result.error) return result;
    const workbook = this.spreadsheetWriter.write({ sheets: evidenceTableSheets(result.data) });
    if (workbook.error) return workbook;
    const stored = await this.storage.put(evidenceTableKey(run.id), workbook.data.bytes, XLSX_MIME);
    return stored.error ? stored : ok(undefined);
  }

  async handle(run: ExtractionRun): Promise<Result<StageCounts>> {
    const written = await this.write(run);
    if (written.error) return written;
    return ok({ done: 1, failed: 0, skipped: 0 });
  }
}
