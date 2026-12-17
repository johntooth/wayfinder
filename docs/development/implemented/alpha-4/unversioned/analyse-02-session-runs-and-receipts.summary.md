# Implementation summary — A2 Session-Linked Extraction Runs, Stages and Receipts

- **Phase doc**: `analyse-02-session-runs-and-receipts.phase.md`
- **ADR**: ADR-072 §1, §3–§7
- **Upstream version bump**: MINOR (schema change). Not bumped on the fork.
- **Release line**: alpha-4

## What was built

- Domain: `RunStage` (status, `ranAfterFailed`, unit counts) with `declareRunStages`, `beginStage`,
  `finishStage`, `countSkippedUnit`; `ModelStamp`; `StageReceipt` and `receiptMatches`;
  `IStageReceiptRepository`; `ExtractionRun` gains optional `sessionId`, `nodeId`, `stages`,
  `modelStamp` and `isSessionRun`; `IExtractionRunRepository` gains `recordStages`.
- Application: `StartSessionRun` (validates the pinned version, documents, supported stages, the resolved
  schema and the estimate, then creates the run, its documents and records); `SessionRunStages`
  (stage bookkeeping and handler registry); `AdvanceBatchRuns` advances session runs stage by stage;
  `ProcessExtractionTask.processDocument` reads and records receipts for session runs only;
  `estimateRunFit` takes the declared stages and reports `callsByStage`; `digestOf` and `sha256Hex`.
- Adapters: new columns on `app_extraction_runs`, new `app_extraction_stage_receipts`
  (`schema/analyse.ts`, a new file because `wayfinder.ts` is near the 800-line limit);
  `DrizzleStageReceiptRepository`; `recordStages` and the new columns in the run repository;
  the retention target for `app_extraction_runs` now requires `session_id IS NULL`.
- Wiring: the receipts repository is passed to `ProcessExtractionTask` in the web and API containers.

## Files

- **Created**: domain `run-stage.ts`, `stage-receipt.ts`, `stage-receipt-repository.ts` (+ tests);
  application `digest.ts`, `session-run-stages.ts`, `start-session-run.ts`, `session-run-engine.test.ts`,
  `session-run-receipts.test.ts`, `start-session-run.test.ts`; adapters `schema/analyse.ts`,
  `drizzle-stage-receipt-repository.ts` (+ test), migration `0065_session_runs_and_stage_receipts.sql`.
- **Modified**: domain `extraction-run.ts`, `run-fit.ts`, `extraction-run-repository.ts`, index files;
  application `process-extraction-task.ts`, `advance-batch-runs.ts`, `estimate-run-fit.ts`,
  `batch-engine.test.ts`; adapters `schema/wayfinder.ts`, `schema/index.ts`,
  `drizzle-extraction-run-repository.ts`, `drizzle-retention-repository.ts` (+ test);
  `apps/web/src/lib/container-extraction.ts`, `apps/api/src/container.ts`.

## Migrations

`0065_session_runs_and_stage_receipts.sql` — additive (new table, four nullable columns, indexes, one
`ON DELETE SET NULL` foreign key). No `-- data-impact:` line is needed. `db:check` passes.

## Tests

Domain stage and receipt entities; session-run start validation; engine stage order, failure and
`ranAfterFailed`; receipt reuse and skip counts; estimate by stage; adapter SQL-shape tests for the
receipt lookup and the retention exclusion. Domain, application, adapters and API suites were run in
full; web was type-checked. `validate.sh` and e2e are left to CI.

## E2E

None. No behaviour falls in the six groups of `docs/guides/e2e-test-policy.md`; covered at the domain,
use-case and adapter layers.

## Known limitations

- No analyse node exists yet, so nothing creates a session run in the apps: `AdvanceBatchRuns` is not
  given a schema resolver or stage handlers until the analyse node is built. Session runs would idle
  until then.
- Receipt reuse applies only to single-document records, because a multi-file record merges fields
  across files.
- The receipt's `document_id` is not a foreign key; receipts live until their run is swept.
