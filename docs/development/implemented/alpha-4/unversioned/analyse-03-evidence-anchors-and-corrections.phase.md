# Phase — A3 Evidence Anchors, Check Labels and Corrections That Keep Originals

- **Status**: Implemented
- **Version**: not bumped on the fork; set when sent upstream (upstream bump: MINOR — new phase; **no migration**, jsonb only)
- **PRD**: `docs/development/prd/analyse-node.prd.md`
- **ADRs**: ADR-073 (evidence anchors and labelled checks)
- **Sequence**: thread A3 of `_delivery-plan-analyse-then-handoffs.md`; after A2

## 1. Problem

Extraction evidence has free-text locators and quote checks that fail silently. A reviewer cannot tell
how precisely a passage is located or whether the citation checked out, and a correction overwrites the
AI's original value and evidence.

## 2. Goals

- Source references record `anchorLevel`, computed offsets and `check`.
- Offsets are taken only from the verified match, never searched for.
- `applyFieldEdit` keeps the prior value, source reference and derivation in `previous`.
- `ReverifyRunEvidence` re-checks a run's evidence against the stored documents and records what changed.

## 3. Non-goals

- Verdict fields and the analyse node (A4).
- Re-checking evidence at decision time (A7 calls the use case built here).

## 4. Approach

Evidence changes are applied in `extract-document-fields.ts` after `verifyVerbatim`, which now returns
the match position for a single occurrence. `ReverifyRunEvidence` reuses the same check and writes an
audit event listing the checks whose outcome changed.

## 5. Key entities / files

- `packages/domain/src/entities/field-provenance.ts` — `FieldSourceRef.anchorLevel`, offsets, `check`
- `packages/domain/src/entities/verbatim-handling.ts` — return match position for single occurrences
- `packages/domain/src/entities/extraction-record.ts` — `previous` on `applyFieldEdit`
- `packages/application/src/use-cases/extraction/extract-document-fields.ts`
- `packages/application/src/use-cases/extraction/reverify-run-evidence.ts` (new)

## 6. Implementation steps (test-first per CLAUDE.md)

1. Domain tests: `anchorLevel` selection (single occurrence → `span`, repeated → coarser); a failed quote
   yields `check: "fails"`; `previous` on edit.
2. Implement the domain changes.
3. Use-case tests: offsets come from the verified match; `ReverifyRunEvidence` writes an audit event with
   changed checks and leaves unchanged ones alone.
4. Implement.

## 7. Acceptance criteria

- [ ] Offsets are only ever taken from the verified match; never searched for.
- [ ] A failed quote is stored with `check: "fails"`.
- [ ] A correction leaves the original value and evidence in `previous`.
- [ ] Records written before this thread read back with no `anchorLevel` and no `check`, and are not altered.

## 8. Playwright e2e

None. No user-visible surface ships in this thread.

## 9. Migration

None; `app_extraction_records` jsonb shape only.

## 10. Risks / open questions

- Standalone extraction runs also start recording anchors and checks; no standalone screen changes in this plan.

## 11. Change summary (approved)

Approved as part of the delivery plan's approved change summary (§8 of `_delivery-plan-analyse-then-handoffs.md`).

Evidence now says how precisely it is located and whether its quote checked out, a correction keeps
what the AI originally found, and a run's evidence can be re-checked later.

- **Business rules changing**
  - A source reference records `anchorLevel`, `check` and, at `span` level, character offsets. Offsets are
    the position of the one occurrence of a quote that is found byte for byte in the whole document text.
  - A quote that occurs more than once stays at `document` level with no offsets; a quote not found is
    stored with `check: "fails"` and the reference is kept; a reference with no quote is `unchecked`.
  - Correcting a field keeps the original value, provenance, source reference and derivation in
    `previous`; a second correction keeps the first finding.
  - `ReverifyRunEvidence` recomputes labelled checks against the documents and writes an
    `extraction_run.evidence_reverified` audit event listing changed checks. Stored records are not altered.
- **UI** — none.
- **Database & migration** — none (jsonb shape only).
- **Out of scope** — the evidence table and verdict fields; the decision-time call to re-verification.
- **Version** — upstream bump: MINOR (new phase, no schema change). Not bumped on the fork.
