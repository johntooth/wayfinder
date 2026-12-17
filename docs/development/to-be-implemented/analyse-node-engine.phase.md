# Phase — Analyse Node Engine: Session Runs, Stages, Evidence and Receipts

- **Status**: Awaiting review
- **Target version**: 0.50.0 (bump: MINOR — schema change)
- **PRD**: `docs/development/prd/analyse-node.prd.md`
- **ADRs**: ADR-072 (analyse node waits on an extraction run), ADR-073 (evidence anchors and labelled checks)
- **Sequence**: phase 1 of 8; depends on phase 0 (`reference-integrity.phase.md`)

## 1. Problem

The extraction engine runs only for extraction flows, as one implicit pipeline, with free-text locators
and silent quote failures. The analyse node needs a run linked to a guided session, explicit stages,
evidence whose precision and check outcome are recorded, receipts so rubric changes do not re-extract,
and corrections that keep the original.

## 2. Goals

- An extraction run can belong to a guided session and node, pinned to the guided flow's version.
- A run has declared stages with status and `ranAfterFailed`.
- Source references record `anchorLevel`, computed offsets and `check`.
- Unchanged (document, stage) units are skipped by receipt.
- A run records the model and stage prompt digests.
- `applyFieldEdit` keeps the prior value, source reference and derivation in `previous`.

## 3. Non-goals

- The analyse node type and its UI (phase 2).
- Findings (phase 3).

## 4. Approach

Add the session link and stage model to the existing aggregate (ADR-060 holds). The batch engine gains a
session-run branch that reads the schema from the node config in the version snapshot. Stage order is
`extract → adjudicate → findings → summary`; this phase implements `extract` and `summary` and the
stage scaffolding. Evidence changes are applied in `extract-document-fields.ts` after `verifyVerbatim`.

## 5. Key entities / files

- `packages/domain/src/entities/extraction-run.ts` — session link, `RunStage`, stamp
- `packages/domain/src/entities/stage-receipt.ts` (new) — receipt key and match
- `packages/domain/src/entities/field-provenance.ts` — `FieldSourceRef.anchorLevel`, offsets, `check`
- `packages/domain/src/entities/extraction-record.ts` — `previous` on `applyFieldEdit`
- `packages/domain/src/entities/verbatim-handling.ts` — return match position for single occurrences
- `packages/application/src/use-cases/extraction/` — `advance-batch-runs.ts`, `process-extraction-task.ts`,
  `extract-document-fields.ts`, `estimate-run-fit.ts`, `retry-failed.ts`; new `reverify-run-evidence.ts`
- `packages/adapters/src/db/schema/wayfinder.ts` — columns and receipts table; extraction run repository

## 6. Implementation steps (test-first per CLAUDE.md)

1. Domain tests: stage transitions and `ranAfterFailed`; receipt matching on (content hash, stage config
   digest, model); `anchorLevel` selection (single occurrence → `span`, repeated → coarser); `previous`
   on edit.
2. Implement the domain changes.
3. Use-case tests: a session run reads its schema from the node config; a failed document does not stop
   `summary`; a receipt match skips a unit and counts it as skipped; `ReverifyRunEvidence` writes an
   audit event with changed checks; the estimate covers every stage.
4. Implement the use cases and the batch-engine branch.
5. Adapter tests for the new columns and receipts repository.
6. Generate the migration.

## 7. Acceptance criteria

- [ ] Standalone extraction runs behave exactly as before (existing tests unchanged).
- [ ] A session run is pinned to the guided flow version and the node id.
- [ ] Offsets are only ever taken from the verified match; never searched for.
- [ ] A failed quote is stored with `check: "fails"`.
- [ ] A correction leaves the original value and evidence in `previous`.
- [ ] Re-running with unchanged `extract` config skips `extract` for unchanged documents (the
  adjudication-only case is asserted in phase 2, once `adjudicate` exists).

## 8. Playwright e2e

None. No user-visible surface ships in this phase.

## 9. Migration

Generated migration, additive:

- `app_extraction_runs`: add nullable `session_id uuid` (FK `app_sessions`, `on delete set null`),
  `node_id uuid`, `stages jsonb`, `model_stamp jsonb`.
- `app_extraction_stage_receipts`: new table (`id`, `run_id`, `document_id`, `stage`, `source_sha256`,
  `stage_config_digest`, `model`, `output_digest`, `created_at`, `updated_at`), index on
  `(document_id, stage)`.

No destructive or blocking statements, so no `-- data-impact:` declaration is required.

## 10. Risks / open questions

- The batch worker is shared with standalone extraction flows.
- Session runs are swept with their run's retention, not the session's; confirm the retention target
  during build.
