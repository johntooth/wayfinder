# Phase — Analyse Node with Rule Verdicts

- **Status**: Awaiting review
- **Target version**: 0.51.0 (bump: MINOR — new node type; **no migration**, config is jsonb)
- **PRD**: `docs/development/prd/analyse-node.prd.md`
- **ADRs**: ADR-072, ADR-073
- **Sequence**: phase 2 of 8; depends on phase 1 (`analyse-node-engine.phase.md`)

## 1. Problem

There is no guided step that applies a rubric to a set of documents and returns one verdict per rule per
document with its evidence.

## 2. Goals

- `analyse` node type with document set, fields, rules and review threshold.
- `verdict` field type: `pass | fail | partial | na`, with rule id and severity.
- The `adjudicate` stage produces one verdict per rule per document, each with evidence or an explicit
  check label.
- The session waits on the run via `pendingExecutions` and resumes with a step output and an
  evidence-table document.
- Reviewers can filter to failed checks and ambiguous verdicts, and override a verdict.

## 3. Non-goals

- Cross-document findings (phase 3).
- Separation-of-duties on the downstream approval (phase 7).

## 4. Approach

`FlowNodeType` gains `"analyse"`. Reaching the node starts a session run (phase 1) and records a
`PendingExecution` with `executor: "extraction_run"`; the existing polling path resumes the session when
the run settles. The document set is chosen from prior upload steps through validated references
(phase 0). Overrides go through `edit-record-field.ts` and so keep `previous` (phase 1). The evidence
table is rendered through the existing document generator.

## 5. Key entities / files

- `packages/domain/src/entities/flow-node.ts` — `AnalyseNodeConfig`, `"analyse"` in `FlowNodeType`
- `packages/domain/src/entities/template-field.ts` — `verdict` field type
- `packages/domain/src/entities/session.ts` — `PendingExecution` executor `extraction_run`
- `packages/application/src/use-cases/session/` — `run-analyse-node.ts` (new); resume path beside `poll-a2a-tasks.ts`
- `packages/application/src/use-cases/extraction/build-extraction-prompt.ts` — adjudication prompt
- `packages/application/src/use-cases/extraction/edit-record-field.ts` — verdict override
- `apps/web` — analyse node panel, result card, evidence table, review filter

## 6. Implementation steps (test-first per CLAUDE.md)

1. Domain tests: `AnalyseNodeConfig` accessors and defaults; `verdict` parsing; review-filter predicate
   (`check !== "holds"` or confidence under threshold).
2. Use-case tests: reaching the node starts one run and one pending execution; settle resumes the session
   with the step output; a verdict without evidence carries `unchecked`; override keeps `previous`.
3. Implement.
4. Component tests for the editor panel, result card and evidence table.
5. Update `docs/features.md`.

## 7. Acceptance criteria

- [ ] One verdict per (rule, document), each with evidence or a label.
- [ ] The session waits and resumes without an operator turn.
- [ ] An override is audited and keeps the original.
- [ ] The analyse output can be named as an approval subject (ADR-040).
- [ ] Publishing a version that changes only rules re-runs `adjudicate` onward and skips `extract` for
  unchanged documents.

## 8. Playwright e2e

Group 3 (file upload and download) applies to downloading the evidence-table document: one spec that
uploads fixtures, runs the node in test mode and downloads the document. Everything else is component and
use-case tests.

## 9. Migration

None.

## 10. Risks / open questions

- Large document sets make the session wait a long time; the run's preview and cost ceiling still apply.
