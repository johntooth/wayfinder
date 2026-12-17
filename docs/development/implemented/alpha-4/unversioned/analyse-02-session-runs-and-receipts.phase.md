# Phase — A2 Session-Linked Extraction Runs, Stages and Receipts

- **Status**: Implemented
- **Version**: not bumped on the fork; set when sent upstream (upstream bump: MINOR — schema change)
- **PRD**: `docs/development/prd/analyse-node.prd.md`
- **ADRs**: ADR-072 (analyse node waits on an extraction run) §1, §3–§7
- **Sequence**: thread A2 of `_delivery-plan-analyse-then-handoffs.md`; after A1

## 1. Problem

The extraction engine runs only for extraction flows, as one implicit pipeline. The analyse node needs a
run linked to a guided session, explicit stages, receipts so rubric changes do not re-extract, a record
of the model and prompts that produced it, and a retention rule that keeps the run while its session
relies on it.

## 2. Goals

- An extraction run can belong to a guided session and node, pinned to the guided flow's version.
- A run has declared stages with status and `ranAfterFailed`.
- Unchanged (document, stage) units are skipped by receipt.
- A run records the model and stage prompt digests.
- The estimate covers every stage.
- A session run is not swept by the `app_extraction_runs` retention target while its session exists.

## 3. Non-goals

- Evidence anchors, check labels and corrections (A3).
- The analyse node type and its UI (A4, A5).
- Findings (A6).

## 4. Approach

Add the session link and stage model to the existing aggregate (ADR-060 holds). The batch engine gains a
session-run branch that reads the schema from the node config in the version snapshot. Stage order is
`extract → adjudicate → findings → summary`; this thread implements `extract` and `summary` and the
stage scaffolding. The retention target for `app_extraction_runs` gains a `session_id IS NULL` condition,
so a run with a session falls back to the run policy only if its session is deleted (`on delete set null`).

## 5. Key entities / files

- `packages/domain/src/entities/extraction-run.ts` — session link, `RunStage`, model stamp
- `packages/domain/src/entities/stage-receipt.ts` (new) — receipt key and match
- `packages/application/src/use-cases/extraction/` — `advance-batch-runs.ts`, `process-extraction-task.ts`,
  `estimate-run-fit.ts`, `retry-failed.ts`
- `packages/adapters/src/db/schema/wayfinder.ts` — columns and receipts table; extraction run repository
- `packages/adapters/src/repositories/drizzle-retention-repository.ts` — session-run exclusion

## 6. Implementation steps (test-first per CLAUDE.md)

1. Domain tests: stage transitions and `ranAfterFailed`; receipt matching on (content hash, stage config
   digest, model).
2. Implement the domain changes.
3. Use-case tests: a session run reads its schema from the node config; a failed document does not stop
   `summary`; a receipt match skips a unit and counts it as skipped; the estimate covers every stage.
4. Implement the use cases and the batch-engine branch.
5. Adapter tests: new columns, receipts repository, and a retention test proving a run with `session_id`
   set is never deleted while a run without one is.
6. Generate the migration.

## 7. Acceptance criteria

- [ ] Standalone extraction runs behave exactly as before (existing tests unchanged).
- [ ] A session run is pinned to the guided flow version and the node id.
- [ ] Re-running with unchanged `extract` config skips `extract` for unchanged documents (the
  adjudication-only case is asserted in A4, once `adjudicate` exists).
- [ ] The run records the model and each stage's prompt digest.
- [ ] The retention sweep never deletes a run whose `session_id` is set.

## 8. Playwright e2e

None. No user-visible surface ships in this thread.

## 9. Migration

Generated migration, additive:

- `app_extraction_runs`: add nullable `session_id uuid` (FK `app_sessions`, `on delete set null`),
  `node_id uuid`, `stages jsonb`, `model_stamp jsonb`; index on `session_id`.
- `app_extraction_stage_receipts`: new table (`id`, `run_id` FK `on delete cascade`, `document_id`,
  `stage`, `source_sha256`, `stage_config_digest`, `model`, `output_digest`, `created_at`, `updated_at`),
  index on `(document_id, stage)`.

No destructive or blocking statements, so no `-- data-impact:` declaration is required.

## 10. Risks / open questions

- The batch worker is shared with standalone extraction flows.
- Session runs are kept as long as their session; storage grows with analysed sessions.

## 11. Change summary (approved)

Approved as part of the delivery plan's approved change summary (§8 of `_delivery-plan-analyse-then-handoffs.md`).

An extraction run can now be owned by a guided session's analyse node, declare its stages, remember
what it has already done, and stay while its session does.

- **Business rules changing**
  - A run created for a session carries the session, node, declared stages (`extract` always, then
    `adjudicate`, `findings`, `summary` where the node asks) and the model stamp it ran under.
  - A stage unit (document, stage) whose document hash, stage config digest and model match an earlier
    receipt is skipped and counted, not redone.
  - The estimate covers every declared stage, not only extract.
  - `app_extraction_runs` retention never sweeps a row whose `session_id` is set.
  - A stage that fails lets later stages run and marks them `ranAfterFailed`.
- **UI** — none.
- **Database & migration** — `0065_session_runs_and_stage_receipts`: four nullable columns and an index on
  `app_extraction_runs`; new `app_extraction_stage_receipts`. Additive, so no `-- data-impact:` line.
- **Out of scope** — the analyse node itself, adjudicate/findings handlers, and the editor.
- **Version** — upstream bump: MINOR (schema change). Not bumped on the fork.
