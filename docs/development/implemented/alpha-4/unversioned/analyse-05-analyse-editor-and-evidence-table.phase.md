# Phase — A5 Analyse Node Editor, Result Card and Evidence Table

- **Status**: Implemented
- **Version**: not bumped on the fork; set when sent upstream (upstream bump: MINOR — new feature surface; **no migration**)
- **PRD**: `docs/development/prd/analyse-node.prd.md`
- **ADRs**: ADR-072, ADR-073
- **Sequence**: thread A5 of `_delivery-plan-analyse-then-handoffs.md`; after A4

## 1. Problem

After A4 the analyse node runs but has no editor panel, and reviewers have no view of verdicts beside
their evidence.

## 2. Goals

- Analyse node panel in the flow editor: document set, fields, rules, review threshold.
- Session result card for the analyse step.
- Evidence table with labelled checks, a review filter (failed checks and ambiguous verdicts) and verdict override.
- Evidence-table document rendered through the existing document generator.

## 3. Non-goals

- Findings section (A6).

## 4. Approach

UI over A4's `analyse` router. The evidence-table document is produced in the `summary` stage through
the existing document generator, so it can be downloaded and named as the approval subject.

## 5. Key entities / files

- `packages/application/src/use-cases/extraction/` — `summary` stage writes the evidence-table document
- `apps/web` — analyse node panel, result card, evidence table, review filter, override dialog
- `docs/features.md`

## 6. Implementation steps (test-first per CLAUDE.md)

1. Use-case test: `summary` writes one evidence-table document listing every (rule, document) verdict with
   its evidence and label.
2. Component tests for the editor panel, result card, evidence table, review filter and override dialog.
3. Implement.
4. Playwright spec (below).
5. Update `docs/features.md`.

## 7. Acceptance criteria

- [ ] A designer can configure every `AnalyseNodeConfig` setting from the panel.
- [ ] The review filter shows exactly the verdicts the A4 predicate selects.
- [ ] An override from the table shows the original beside the new value.
- [ ] The evidence-table document downloads and lists every verdict with its evidence or label.

## 8. Playwright e2e

Group 3 (file upload and download): one spec that uploads fixtures, runs the node in test mode and
downloads the evidence-table document. Everything else is component and use-case tests.

## 9. Migration

None.

## 10. Risks / open questions

- Large evidence tables need paging in the session view.

## 11. Change summary (approved)

Approved as part of the delivery plan's approved change summary (§8 of `_delivery-plan-analyse-then-handoffs.md`).

- **Goal** — a designer can add and configure an Analyse step on the canvas, and a person running the session
  sees its result, reviews the verdicts that need them, corrects any, and downloads the evidence table.
- **Business rules**
  - The analyse run's `summary` stage writes the evidence table as a workbook: every (rule, document) verdict with
    its evidence, location, check label, review flag and, for a corrected verdict, the AI's original.
  - A correction rewrites the workbook, so the download always matches the screen.
  - A finished analyse step records an outcome message in the chat, which the result card sits under.
  - The review filter lists exactly the verdicts the engine marks as needing review.
  - The session owner, admins and the session's approvers may read and download; the owner and admins may correct.
- **UI** — Analyse node on the canvas and in the step picker; an editor with the document steps, fields, rules with
  severity, instruction and review threshold; a result card with a results dialog (filter, paging, correction) and
  a download link; "Analysing documents…" while the session waits.
- **Database & migration** — none.
- **Out of scope** — findings (A6); separation of duties on who may correct (A7).
- **Version** — upstream bump: MINOR (new feature surface). Not bumped on the fork.
