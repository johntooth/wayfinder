# PRD — Analyse Node: Evidence-Anchored Rule Verdicts and Cross-Document Findings

- **Status**: Draft
- **Date**: 2026-12-17
- **Author**: Claude Code, drafted for the repo owner's review
- **Target version**: MINOR per thread, planned 0.49.0–0.54.0 (threads A1–A6 of `to-be-implemented/_delivery-plan-analyse-then-handoffs.md`; see `docs/guides/versioning.md`)

## 1. Problem

Reviewers in document-heavy processes read submissions one at a time. They cannot reliably
apply the same rubric to every document, and they cannot see what only shows up across the
set: a clause most contracts omit, a figure that creeps upward by date, a condition that
always co-occurs with another. When AI helps today, it produces prose the reviewer has to
verify by re-reading the sources.

## 2. Users / Personas

- **Flow designer** — configures what is analysed and which rules apply, without code.
- **Reviewer / operator** — confirms or overrides each verdict from its cited passage.
- **Approver** — decides with the evidence table as the approval subject.
- **Auditor** — needs to know which rules, model and documents produced a verdict.

## 3. Goals

- A flow designer can add an analyse step to a guided flow, choosing the document set, the
  fields, the rules (pass/fail/partial/na with severity) and the finding thresholds.
- Every verdict and finding cites the passage it rests on, with how precisely it is located
  and whether the citation checked out.
- Patterns, trends, relationships and outliers are counted by code; the model only words them.
- Coverage (documents analysed, excluded and why) is always part of the result.
- Changing only the rules re-adjudicates without re-extracting unchanged documents.
- A reviewer's correction keeps the original AI verdict and its evidence.

## 4. Non-goals

- Automatic approval or rejection of anything.
- Standalone extraction-flow features beyond what the analyse node needs.
- Using an external document pipeline (womblex) as a service; only its design lessons are
  adopted.

## 5. Key entities

| Entity | Lives in | New / existing | Notes |
| ------ | -------- | -------------- | ----- |
| `AnalyseNodeConfig` | `packages/domain/src/entities/flow-node.ts` | new | document set, fields, rules, thresholds, review threshold |
| `ExtractionRun` | `packages/domain/src/entities/extraction-run.ts` | existing | gains session link, stages, model/prompt stamp |
| `FieldSourceRef` | `packages/domain/src/entities/field-provenance.ts` | existing | gains `anchorLevel`, offsets, `check` (ADR-073) |
| `ExtractionFieldResult` | `packages/domain/src/entities/extraction-record.ts` | existing | `verdict` type; `previous` kept on correction |
| `StageReceipt` | `packages/domain/src/entities/stage-receipt.ts` | new | (document hash, stage config digest, model) |
| `Finding` | `packages/domain/src/entities/finding.ts` | new | kind, statement, records, evidence, computed basis, coverage |

## 6. User stories

1. As a flow designer, I can add an analyse step after an upload step and pick which uploads it analyses.
2. As a flow designer, I can define rules with an id, description, severity and verdict scale.
3. As a reviewer, I can see each document's verdict per rule beside the cited passage, and filter to failed checks and ambiguous verdicts.
4. As a reviewer, I can override a verdict, and the original remains visible with its evidence.
5. As a reviewer, I can see findings across the set with the numbers they rest on and the records they span.
6. As an approver, I can approve with the analyse step's evidence table as the subject.
7. As an auditor, I can see which flow version, model and prompt digest produced a run.

## 7. Pages / surfaces affected

- Flow editor — new Analyse node panel (document set, fields, rules, findings, thresholds).
- Session chat — analyse step result card; evidence table with labelled checks and review filter.
- Approvals inbox — analyse output as approval subject.
- tRPC: `analyse.getResult`, `analyse.overrideVerdict` (added); `extraction.*` gains session-run reads.

## 8. Database changes

| Table | Change | Prefix valid? |
| ----- | ------ | ------------- |
| `app_extraction_runs` | add nullable `session_id`, `node_id`, `stages jsonb`, `model_stamp jsonb` | n/a |
| `app_extraction_stage_receipts` | NEW | yes (app_) |
| `app_extraction_findings` | NEW | yes (app_) |
| `app_extraction_records` | jsonb shape only (`anchorLevel`, `check`, `previous`) | n/a |

## 9. Architectural decisions

- ADR-072 — the analyse node waits on an extraction run; the session never batches.
- ADR-073 — evidence anchors and labelled checks.
- ADR-074 — findings are computed; the model explains them.
- ADR-071 — references resolve at publish and at load (thread A1; the document set relies on it).
- Assumes `060-analysis-is-an-extraction-run-mode.adr.md`, `033-extraction-flows.adr.md`, ADR-053,
  `015-flow-versioning-snapshots.adr.md`.

## 10. Acceptance criteria

- [ ] Reaching an analyse node starts a session run and the session waits via `pendingExecutions`; the session resumes when the run settles.
- [ ] A run's stages record status and `ranAfterFailed`; a failed document does not stop later stages.
- [ ] A verified quote that occurs once is stored at `span` level with computed offsets; otherwise a coarser level; never a searched position.
- [ ] A failed quote check is stored as `check: "fails"` and appears in the review filter.
- [ ] A correction moves the prior value, source reference and derivation into `previous`.
- [ ] Every rule produces one verdict per document, each with evidence or an explicit `unchecked`/`fails` label.
- [ ] A finding with no records is refused; every finding stores `computed_basis` and `coverage`.
- [ ] A fixture with a planted pattern yields a finding spanning exactly the planted records, with the same result on re-run.
- [ ] Publishing a version that changes only rules re-runs `adjudicate` onward and skips `extract` for unchanged documents.
- [ ] The estimate includes every stage.
- [ ] A session-linked run is not swept by run retention while its session exists.

## 11. Out of scope / future work

- Analysis across a whole case's contributions is not in the Analyse track; it ships with Handoffs
  as thread H6, after the joins (H4).
- Documents carrying a sensitivity label before being sent to a hosted model.

## 12. Risks / open questions

- The batch worker shared with standalone extraction flows gains a session-run branch.
- Near-duplicate clustering parameters need fixture tuning.
- Session-linked runs are kept as long as their session, so storage grows with analysed sessions.
