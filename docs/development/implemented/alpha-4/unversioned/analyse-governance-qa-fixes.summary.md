# Implementation summary — analyse and approval governance QA fixes

**Version:** upstream PATCH; not bumped on the fork (temporary override in `CLAUDE.md`).
**Base:** `main`. **Source issue:** none (found in QA of the A1–A8 stack).

## 1. Evidence re-check reads the pinned version

- **Root cause:** `DecisionGovernance.recheckEvidence` looked the subject step up
  in the live `app_flow_nodes` rows. A draft that retyped or deleted the analyse
  step made the re-check return null for sessions pinned to a version that still
  had it, so the approver was not warned and nothing was recorded.
- **Fix:** the subject step is found in the graph the session runs on
  (`resolveSessionGraph`), as the separation-of-duties and recent sign-in checks
  already do. `EvidenceRecheckDeps` now carries the graph dependencies and sessions.
- **Regression test:** `decision-governance.test.ts` — "re-checks a pinned
  session's analyse step after the draft deletes it".

## 2. Malformed analyse step id returns 404, not 500

- **Root cause:** `app_extraction_runs.node_id` is `uuid`; a non-UUID id reached
  Postgres, which raised `invalid input syntax for type uuid`, mapped to
  `INFRA_FAILURE` and returned as 500.
- **Fix:** the analyse router's `nodeId` is `z.string().guid()` (400 from input
  validation); the evidence-table route answers 404 for a non-UUID id before
  reading anything.
- **Regression tests:** `analyse.test.ts` — "rejects a step id that is not a step
  id before reading anything"; new `evidence-table/route.test.ts` — 404 for a
  malformed id without reading the run, and 404 for a well-formed step with no
  analysis.

## 3. `pnpm audit` high and critical advisories

- **Root cause:** transitive `cross-spawn` 7.0.x, `minimatch` 11 ≤ 11.0.6 and
  `vite` 6.4.5 resolved below patched versions.
- **Fix:** root `pnpm.overrides` raised — `vite` ^6.4.6, `minimatch@9/10/11`
  ≥ 11.0.7 < 12, `cross-spawn@7` ≥ 7.1.1 < 8. Three moderate advisories remain,
  below the `validate.sh` threshold.

## E2E

None. No fixed behaviour falls in the six groups of `e2e-test-policy.md`; the
regression tests above are the guard.

## Unchanged by design

Every evidence re-check, the decision modal's preview included, keeps writing its
`extraction_run.evidence_reverified` audit entry.

## Deviations

The e2e analyse seed (`apps/web/src/lib/e2e-fixtures-analyse.ts`) marked its flow
published without recording a version. Its session was therefore unpinned, the
analyse run failed with "This run is not pinned to an analyse step", and
`POST /api/test/seed` returned 500. The seed now calls `publishFlowVersion`. This was
found while capturing the before/after screenshots and is outside the approved plan.
