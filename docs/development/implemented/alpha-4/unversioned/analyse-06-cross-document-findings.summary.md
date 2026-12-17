# Implementation summary — A6 Computed Cross-Document Findings

- **Phase doc**: `analyse-06-cross-document-findings.phase.md`
- **ADRs**: ADR-074, ADR-073
- **Upstream version bump**: MINOR (schema change). Not bumped on the fork.
- **Release line**: alpha-4

## What was built

- Domain: `Finding`, `NewFinding`, `FindingCoverage`, the refusal of an uncited finding, a check that a statement
  introduces no number its basis lacks, and `describeFinding`, the deterministic wording used when the model cannot
  be trusted. `detectFindings` finds four kinds from the analysed records: patterns (a rule failing in a share of
  documents, a value or wording shared across them), trends (a field moving monotonically over an ordering field),
  relationships (two rules failing together) and outliers (modified z-score). `AnalyseNodeConfig.findings` carries
  the thresholds and the trend, relationship and outlier choices; the domain's schema check validates them.
- Application: `RunFindingsStage` reads the node's config from the pinned version, detects, words each finding from
  its basis only, writes coverage and replaces the run's findings. `RunAnalyseNode` declares the `findings` stage and
  stamps its prompt digest only when the step asks for findings. `analyseSessionRunSupport` supplies the stage to the
  batch engine, budgeted at the most findings a run can hold. `GetAnalyseResult` returns the findings, and the
  evidence-table workbook gains a Findings sheet.
- Adapters: `app_extraction_findings` with `DrizzleFindingRepository` (replace-for-run in one transaction, list by
  run in ranked order). Wired in the web and API containers.
- Web: a findings section in the results dialog with its view model, and the findings block in the analyse editor
  with its form-to-config conversion.

## Files

- **Created**: domain `finding.ts`, `finding-detection.ts`, `finding-repository.ts` (+ tests); application
  `run-findings-stage.ts` (+ test); adapters `drizzle-finding-repository.ts` (+ test),
  `0066_extraction_findings.sql` and its snapshot; web `analyse-findings-model.ts` (+ test),
  `analyse-findings-section.tsx`, `analyse-findings-settings.tsx`.
- **Modified**: `analyse-node.ts`, `run-analyse-node.ts`, `analyse-session-run-support.ts`, `analyse-result.ts`,
  `analyse-evidence-table.ts`, adapters schema `analyse.ts`, web `analyse-step-model.ts`, `analyse-step-modal.tsx`,
  `analyse-result-card.tsx`, both containers, the e2e analyse seed, `docs/features.md`.

## Migrations

`0066_extraction_findings.sql`: creates `app_extraction_findings`, a foreign key to `app_extraction_runs` with
`on delete cascade`, and an index on `run_id`. Additive; carries no `-- data-impact:` line. Generated with
`db:generate`; `db:check` passes.

## Tests

Domain: planted pattern, trend, relationship and outlier fixtures each yield exactly one finding over exactly the
planted records, identically on re-run; uncited findings refused; number check; config validation. Application: the
stage (disabled, too few documents, wording from the basis only, fallback wording, coverage including excluded
documents and partial runs, replace-for-run), stage declaration, support wiring, result and workbook. Adapters: table
shape and row mapping. Web: findings view model and the editor's form-to-config conversion. Domain, application,
adapters, API and the touched web suites were run in full; all packages type-check.

## E2E

None; covered by domain, use-case and model-level tests.

## Known limitations

- Clustering and outlier parameters are untuned against realistic fixtures.
- The `findings` stage's cost estimate is an upper bound (one model call per possible finding), so a very large
  run can be blocked by the fit check more readily than it needs to be.
- Detection reads the run's records directly rather than reusing the session pivot reduction.
- The findings view is model-level tested; the components are thin and not rendered in a test.
- A correction after the run does not recompute findings; they reflect the verdicts the run produced.
