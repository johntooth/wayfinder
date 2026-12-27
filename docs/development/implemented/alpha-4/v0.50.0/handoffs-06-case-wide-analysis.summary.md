# Implementation summary — H6 Analysing a Case's Contributions

- **Phase doc**: `handoffs-06-case-wide-analysis.phase.md`
- **ADRs**: ADR-072 (consequences), ADR-074, ADR-076
- **Version bump**: MINOR (new feature; no schema change) — 0.50.0.
- **Release line**: alpha-4

## What was built

- Domain: `AnalyseNodeConfig.contributions` (slot and document kinds), validated for duplicates and blank slots. A
  contribution document's origin travels in its tree path (`contribution-documents.ts`), with
  `contributionCoverageOf` and `contributionsOfRecord` reading it back. The reference check reports
  `contribution_slot_unknown` for an analyse step, or a `contribution` value, that names a slot or field the flow does not
  declare, which also closes the own-slot check H4 left open.
- Application: `ResolveContributionDocuments` gathers a slot's contributing session's uploads and generated documents, and
  carried copies whose original is gone. `RunAnalyseNode` adds them to the run. `GetAnalyseResult` returns coverage per
  contribution, the contribution each document came from, and the contributions each finding drew on; the evidence table
  gains a Contribution column, a Contributions sheet and a column on findings. `LoadSlotStatuses` derives a session's slot
  statuses. Publish checks slot references.
- Web: the analyse step editor lists the flow's slots with uploads / generated choices; the result card shows a
  "Contributions analysed" section, a "Drawn from" line on each finding and the contribution under each document.

## Files

- **Created**: domain `contribution-documents.ts` (+ test); application `resolve-contribution-documents.ts`,
  `load-slot-statuses.ts` (each with a test).
- **Modified**: domain `analyse-node.ts`, `flow-references.ts` (+ tests); application `run-analyse-node.ts`,
  `analyse-result.ts`, `analyse-evidence-table.ts`, `publish-flow-version.ts` (+ tests); web analyse step model and modal,
  the findings and evidence models and components, `container-extraction.ts`, `container.ts` (no net lines),
  `docs/features.md`.

## Migrations

None.

## Tests

Domain entities (all), application `use-cases` and `services`, web `components`, `server`, `lib` and `app`, with
type-checks for domain, application, adapters, web and the API. `./validate.sh` passes (OSV and Semgrep scans skipped, not available locally), and so does the whole e2e suite against a production build.

## Deviations from the phase doc

- **The config key is `contributions`, not a `documentSet` source**: this node has no `documentSet`; its document choice is
  `documentSteps`, so contributions sit beside it.
- **Naming slots without steps reads the case's documents alone.** An analyse step with no steps ticked reads every file
  in its own session; once slots are ticked that would include the carried copies of the same contributions, so it reads
  none of its own unless steps are named.
- **A document's origin is carried in its tree path** rather than a new column, because the phase has no migration. Coverage
  and attribution are derived when a result is read, not stored with the findings.
- **Coverage is reported on the result and the evidence table**, not inside the stored `FindingCoverage`, for the same
  reason.
- **A cited passage in a finding is not itself labelled with its session**; the document it sits in is, in the evidence
  table and in the finding's "Drawn from" line.
- **The API's analyse result does not carry coverage** (its `GetAnalyseResult` is built without slot statuses), so a case-wide
  step reports no contribution coverage there.
- **Open risk from the phase doc, unchanged:** the run reads documents its endpoint users may not be able to open, and the
  evidence table shows only cited passages. Whether endpoint users may see those passages needs the PRD owner's decision.
- **Component tests are model tests**, as the repo has no component harness.
