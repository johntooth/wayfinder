# Implementation summary — A5 Analyse Node Editor, Result Card and Evidence Table

- **Phase doc**: `analyse-05-analyse-editor-and-evidence-table.phase.md`
- **ADRs**: ADR-072, ADR-073
- **Upstream version bump**: MINOR (new feature surface, no schema change). Not bumped on the fork.
- **Release line**: alpha-4

## What was built

- Application: `evidenceTableSheets` (the workbook's rows from an analyse result); `WriteEvidenceTable`, the
  `summary` stage's work and also run after each correction; `SessionRunSupport.summary` so a kind of step can
  supply its own summary work; `GetAnalyseResult.forRun`; an analyse step now records its outcome in the chat
  (`Completed analysis: …`), as an auto step does.
- Web, flow editor: Analyse in the step picker, a canvas card, and an editor dialog (document steps, the field
  editor the extraction editor uses, rules with severity, instruction, review threshold) whose form↔config
  conversion lives in `analyse-step-model.ts` and is checked by the domain's own schema rules; canvas reference
  checks now cover analyse steps.
- Web, session: `AnalyseResultCard` under the outcome message, a results dialog with the evidence table, review
  filter, paging and a correction dialog showing the AI's verdict beside the new one; an evidence-table download
  route authorised like session documents; the composer is held while the session waits on an analysis.
- API worker and web container pass the evidence-table writer into the session-run support.
- E2E seed: a session that has finished an analyse step, with its run, verdicts and workbook.

## Files

- **Created**: application `analyse-evidence-table.ts`, `write-evidence-table.ts` (+ tests); web
  `analyse-step-model.ts`, `analyse-step-modal.tsx`, `analyse-evidence-model.ts`, `analyse-evidence-table.tsx`,
  `analyse-override-dialog.tsx`, `analyse-result-card.tsx`, the download route, `rf-adapters.test.ts`,
  `e2e-fixtures-analyse.ts`, `e2e/phase-analyse-evidence-table.spec.ts`.
- **Modified**: `session-run-stages.ts`, `analyse-session-run-support.ts`, `analyse-result.ts`,
  `apply-auto-node-result.ts`, `auto-step-outcome.ts`; web node styles, node card, picker, defaults, adapters,
  canvas guidance, step editor, message feed, chat page, automation step state, containers; `docs/features.md`.

## Migrations

None.

## Tests

Evidence-table rows (labels, corrections, review flag, excluded documents); the writer (key, rows, stage counts,
failures); the summary hook in the batch engine; outcome messages for analyse steps; correction rewriting the
workbook without failing when it cannot; the form↔config model, the evidence-table view model (filter, paging,
labels, correction note), canvas adapter and reference checks, the automation step state. Application, API and
web suites were run in full; web and API type-checked.

## E2E

One spec, group 3 (file download): the result card downloads the evidence table as an `.xlsx`. It reads a seeded,
already-finished analyse session, so no AI turn runs. Not run locally; CI runs it.

## Known limitations

- The phase asked for component tests; this repo's web tests are model-level (no component test harness), so the
  behaviour is in `*-model.ts` files with tests and the components are thin.
- The evidence table is a workbook built by the spreadsheet writer, not a template through the document
  generator: no template exists for it, and the writer already produces the export workbooks.
- A verdict can still be corrected after the step has been approved; who may do so and when is A7.
- The editor offers every other step as a possible source of uploads.
- The spec downloads the workbook but does not open it; its rows are asserted in the use-case tests.
- The analyse step is not behind a feature flag.

## Deviations

- Workbook through the spreadsheet writer rather than the document generator (above).
- The analyse editor is routed through the existing step-editor component rather than a new one, to stay within the
  source-size ceiling of the flow config page.
