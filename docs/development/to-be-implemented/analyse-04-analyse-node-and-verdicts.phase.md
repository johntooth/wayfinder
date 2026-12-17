# Phase — A4 Analyse Node and Rule Verdicts (engine)

- **Status**: Awaiting review
- **Version**: not bumped on the fork; set when sent upstream (upstream bump: MINOR — new node type; **no migration**, config is jsonb)
- **PRD**: `docs/development/prd/analyse-node.prd.md`
- **ADRs**: ADR-072, ADR-073
- **Sequence**: thread A4 of `_delivery-plan-analyse-then-handoffs.md`; after A1, A2, A3

## 1. Problem

There is no guided step that applies a rubric to a set of documents and returns one verdict per rule per
document with its evidence.

## 2. Goals

- `analyse` node type with document set, fields, rules and review threshold.
- `verdict` field type: `pass | fail | partial | na`, with rule id and severity.
- The `adjudicate` stage produces one verdict per rule per document, each with evidence or an explicit
  check label.
- The session waits on the run via `pendingExecutions` and resumes with a step output.
- A verdict override keeps the original (A3's `previous`) and is audited.
- tRPC `analyse.getResult` and `analyse.overrideVerdict`.

## 3. Non-goals

- The editor panel, result card, evidence-table document and review filter UI (A5).
- Cross-document findings (A6).
- Separation of duties on the downstream approval (A7).

## 4. Approach

`FlowNodeType` gains `"analyse"`. Reaching the node starts a session run (A2) and records a
`PendingExecution` with `executor: "extraction_run"`; the existing polling path resumes the session when
the run settles. The document set is chosen from prior upload steps through validated references (A1).
Overrides go through `edit-record-field.ts` and so keep `previous` (A3).

## 5. Key entities / files

- `packages/domain/src/entities/flow-node.ts` — `AnalyseNodeConfig`, `"analyse"` in `FlowNodeType`
- `packages/domain/src/entities/template-field.ts` — `verdict` field type
- `packages/domain/src/entities/session.ts` — `PendingExecution` executor `extraction_run`
- `packages/application/src/use-cases/session/` — `run-analyse-node.ts` (new); resume path beside `poll-a2a-tasks.ts`
- `packages/application/src/use-cases/extraction/build-extraction-prompt.ts` — adjudication prompt
- `packages/application/src/use-cases/extraction/edit-record-field.ts` — verdict override
- `apps/web` — `analyse` tRPC router only

## 6. Implementation steps (test-first per CLAUDE.md)

1. Domain tests: `AnalyseNodeConfig` accessors and defaults; `verdict` parsing; review-filter predicate
   (`check !== "holds"` or confidence under threshold).
2. Use-case tests: reaching the node starts one run and one pending execution; settle resumes the session
   with the step output; a verdict without evidence carries `unchecked`; override keeps `previous`; a new
   version that changes only rules re-runs `adjudicate` onward and skips `extract` for unchanged documents.
3. Implement.
4. Router tests for `analyse.getResult` and `analyse.overrideVerdict`.

## 7. Acceptance criteria

- [ ] One verdict per (rule, document), each with evidence or a label.
- [ ] The session waits and resumes without an operator turn.
- [ ] An override is audited and keeps the original.
- [ ] The analyse output can be named as an approval subject (ADR-040).
- [ ] Publishing a version that changes only rules re-runs `adjudicate` onward and skips `extract` for
  unchanged documents.

## 8. Playwright e2e

None; the download spec ships with the evidence table in A5.

## 9. Migration

None.

## 10. Risks / open questions

- The node is usable on `main` only through flow JSON until A5 adds its editor panel.
- Large document sets make the session wait a long time; the run's preview and cost ceiling still apply.
