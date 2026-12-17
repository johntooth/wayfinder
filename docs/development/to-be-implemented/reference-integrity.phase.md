# Phase — Reference Integrity at Publish and at Load

- **Status**: Awaiting review
- **Target version**: 0.49.0 (bump: MINOR — new phase; **no schema change, no migration**)
- **PRD**: `docs/development/prd/flow-handoffs-and-decision-lineage.prd.md`
- **ADRs**: ADR-071 (references resolve at publish and at load)
- **Sequence**: phase 0 of 8 — prerequisite for the analyse node and handoff phases. The approved
  change summary for all eight phases is in the appendix.

## 1. Problem

A `step_field` or `trigger_input` reference that cannot be resolved reads as `""` at run time
(`lookupStepField`, `packages/application/src/services/resolve-field-values.ts`). Publishing does not
check that a reference names an upstream node and a field it produces. Handoff mappings and contribution
slots (later phases) depend on references that are guaranteed to resolve.

## 2. Goals

- Publish refuses any reference that cannot resolve, listing every issue with a stable code.
- Loading a version re-checks it; a not-yet-started session is refused, a running one is told and continues.
- Run-time misses are recorded, not silent.

## 3. Non-goals

- Handoff and slot checks themselves (the checker is extensible; the codes `target_input_missing` and
  `target_slot_unknown` are wired in the handoff phases).
- Changing any value a running session already resolves.

## 4. Approach

A pure `checkFlowReferences` in the domain walks every `FieldValueSource` in every node config and
computes upstream sets with `reachableNodeIds` (`packages/domain/src/entities/flow-graph.ts`) over the
reversed edges. `PublishFlowVersion` calls it and refuses with `VALIDATION_FAILED`. Session start and
resume call it against the pinned version. The resolver records misses on `ai_payload.unresolvedReferences`
and writes `flow.reference_unresolved` audit events.

## 5. Key entities / files

- `packages/domain/src/entities/flow-references.ts` (new) — `ReferenceIssue`, `checkFlowReferences`
- `packages/domain/src/entities/flow-graph.ts` — reused
- `packages/domain/src/entities/session-message.ts` — `AiTurnPayload.unresolvedReferences`
- `packages/application/src/use-cases/flow/publish-flow-version.ts` — refuse on issues
- `packages/application/src/services/resolve-field-values.ts` — record misses
- Session start/resume use cases in `packages/application/src/use-cases/session/` — load-time check

## 6. Implementation steps (test-first per CLAUDE.md)

1. `flow-references.test.ts`: fixtures for each code, including a branch where the referenced node is a
   sibling (`input_unreachable`), cycles, and trigger inputs.
2. Implement `checkFlowReferences`.
3. `publish-flow-version.test.ts`: refusal lists all issues by node name; a clean flow publishes unchanged.
4. Load-time tests: unstarted session refused; running session gets a system message and audit event.
5. Resolver tests: a miss is recorded and still returns `""`.
6. Flow editor: show the publish issues against the nodes they name (component test).

## 7. Acceptance criteria

- [ ] `input_missing`, `input_out_of_order` and `input_unreachable` are produced by the checker for their
  fixtures (the two handoff codes are wired and tested in phases 4 and 5).
- [ ] Publish collects every issue before refusing.
- [ ] A running session is never halted by a load-time issue.
- [ ] Existing published versions are not altered.

## 8. Playwright e2e

None. No behaviour falls in the six groups of `docs/guides/e2e-test-policy.md`; covered by domain,
use-case and component tests.

## 9. Migration

None.

## 10. Risks / open questions

- Flows that publish today with dangling references are refused at their next publish.

---

## Appendix — Approved change summary (all eight phases)

Approved 2026-12-17. Three capabilities across eight phases on `main`: an analyse node that adjudicates a
rubric and finds cross-document patterns with every finding tied to cited source; flow-to-flow handoffs
(fan-out, fan-in, wait-for-result) whose audit trail follows the final decision; and approval governance
(designer-configured separation of duties plus remaining zero-trust checks). It reuses extraction runs,
field provenance, trigger inputs, unattended runs, the immutable approval record and the audit hash chain.

| Phase | PRD | Scope | Version |
|---|---|---|---|
| 0 | Handoffs | Reference integrity at publish and load | 0.49.0 |
| 1 | Analyse | Session-linked extraction run, stages, evidence labels, receipts, run stamp, edits keep originals | 0.50.0 |
| 2 | Analyse | Analyse node with rule verdicts | 0.51.0 |
| 3 | Analyse | Computed cross-document findings | 0.52.0 |
| 4 | Handoffs | Fan-out, case, handoff rows, assignee, lineage, document + knowledge capture, retention rule | 0.53.0 |
| 5 | Handoffs | Joins (fan-in, wait-for-result), deadline + `missing`, changes requested on a contribution | 0.54.0 |
| 6 | Handoffs | Cross-organisation handoffs and permissions | 0.55.0 |
| 7 | Governance | Separation-of-duties rules, re-verification at decision, step-up check | 0.56.0 |

### Goal
- Reviewers get checkable evidence (verdict beside the exact passage) and cross-document patterns.
- Processes split across 2–3 flows hand off without a mega flow.
- An auditor starts from a final decision and sees every contributing flow, approval, document and knowledge source.
- Flow designers set separation-of-duties rules without code.

### Business rules changing
- Publish refuses unresolved references with stable codes; running sessions are told, not halted.
- An analyse node starts a session-linked run and the session waits; every verdict and finding cites evidence; failed checks are labelled and routed to review; counts are computed, the model explains.
- A completed handoff node creates the target session in the case, owned by the resolved assignee; the target must accept the source; the upstream user sees it only if permitted.
- A join continues when required slots fill, or at its deadline with `missing` slots; branch rules route on status; changes requested on a contribution reopen the upstream session.
- A decided approval locks lineage into `record_snapshot`; contributing sessions are retained as long as the decision.
- …and 5 more (separation-of-duties enforcement, cross-organisation opt-in, `carryDocuments`, receipts, edits keep originals).

### UI / visible behaviour
- Flow editor: analyse node, handoff node, contribution slots and join deadline, handoff acceptance, separation-of-duties rules.
- Session: evidence table with labelled checks and review filter; "Awaiting contributions" with per-slot status.
- Approvals inbox: contributions and their approvers in the subject.
- New Case audit / Decision lineage page.
- Publish refusals name the unresolved reference; separation-of-duties refusals name the rule.

### Database & migration impact
- New: `app_cases`, `app_session_handoffs`, `app_extraction_findings`, `app_extraction_stage_receipts`.
- Nullable columns on `app_extraction_runs`, `app_session_uploads`, `app_sessions`; `origin` gains `handoff`.
- Partial unique index on `app_session_handoffs` (active rows with a slot), declared `-- data-impact: preserved`.
- jsonb-only additions: source-reference anchor/check, `record_snapshot.lineage`, retrieved chunks, knowledge hashes, node config.
- Permissions `flow:handoff`, `flow:handoff_cross_org` seeded and back-filled; all migrations generated and additive.

### Risks
- Flows with dangling references are refused at their next publish.
- Retention keeps contributing sessions longer than their own policy.
- Cross-organisation handoffs move data across an organisation boundary.
- Carried documents duplicate storage; pre-phase-4 uploads show as `unhashed`.
- Phase 1 touches the batch worker standalone extraction flows use.

### Out of scope
- Notifications for handoffs and assignments.
- Standalone extraction-flow features beyond analyse-node needs.
- Womblex as a service.
- External ledger or PKI beyond existing signing.
- Any automatic decision by the analyse node.

### Deviations
- The uploaded design doc's `evaluation_run`/`rubric`/`evidence` tables, HMAC and `requestRef` are replaced by the approach agreed in review.
- "Finding without evidence is rejected" becomes "labelled and routed to review".
- Docs land on the session branch on the fork, not `docs/<slug>/claude-<username>`; upstream follows.
- Phase 0 is fix-shaped but targets `main` (`release/alpha-3` is not on the remote).
- The phase 7 step-up check was not explicitly confirmed during planning.

### Build details
- **Architecture:** complies with ADR-001; rules are pure domain, persistence in adapters, wiring in the container.
- **Docs:** 3 PRDs, 8 ADRs (071–078), 8 phase docs.
- **Version:** one MINOR per phase, 0.49.0–0.56.0 on `main`, applied by `/build`; release line `alpha-4`.
