# Phase — A6 Computed Cross-Document Findings

- **Status**: Awaiting review
- **Version**: not bumped on the fork; set when sent upstream (upstream bump: MINOR — schema change)
- **PRD**: `docs/development/prd/analyse-node.prd.md`
- **ADRs**: ADR-074 (findings are computed; the model explains them), ADR-073
- **Sequence**: thread A6 of `_delivery-plan-analyse-then-handoffs.md`; after A5

## 1. Problem

Patterns, trends, relationships and outliers across a document set are what a reviewer cannot see one
document at a time, and models miscount when asked to tally them.

## 2. Goals

- A `findings` stage that detects candidates deterministically from records and verdicts.
- The model words each finding from the numbers it is given.
- Each finding stores its records, evidence, computed basis and coverage.
- Rule failures that cluster are reported as patterns referencing the underlying verdicts.
- A findings section in the analyse result, with numbers and record links.

## 3. Non-goals

- Analysis across a case's contributions (H6).

## 4. Approach

Pure detection functions over records (reusing the pivot reduction in `field-report-pivot.ts` and the
counting approach of `run-facts.ts`), with thresholds and ordering fields from the node config. Recurring
wording is found by near-duplicate clustering of quoted evidence with a fixed seed. The model call
receives `computed_basis` only and returns a statement.

## 5. Key entities / files

- `packages/domain/src/entities/finding.ts` (new) — `Finding`, detection functions, refusal rule
- `packages/application/src/use-cases/extraction/run-findings-stage.ts` (new)
- `packages/adapters/src/db/schema/wayfinder.ts` — `app_extraction_findings`; findings repository
- `apps/web` — findings section of the analyse result

## 6. Implementation steps (test-first per CLAUDE.md)

1. Domain tests with fixtures containing a planted pattern, a planted trend, a planted co-occurrence and
   a planted outlier; assert exact records spanned and identical results on re-run.
2. Test that a finding with no records is refused and that coverage reflects excluded documents.
3. Implement detection and the stage.
4. Adapter tests for the findings repository.
5. Component tests for the findings view.

## 7. Acceptance criteria

- [ ] Each planted fixture yields exactly one finding spanning exactly the planted records.
- [ ] Statements never introduce numbers absent from `computed_basis` (test asserts on the prompt input).
- [ ] Coverage is written for every run, including partial runs.

## 8. Playwright e2e

None; covered by domain, use-case and component tests.

## 9. Migration

Generated, additive: new `app_extraction_findings` (`id`, `run_id` FK `on delete cascade`, `kind`,
`statement`, `record_ids uuid[]`, `evidence jsonb`, `computed_basis jsonb`, `coverage jsonb`,
`created_at`, `updated_at`), index on `run_id`. No `-- data-impact:` declaration required.

## 10. Risks / open questions

- Clustering parameters need tuning against realistic fixtures.
