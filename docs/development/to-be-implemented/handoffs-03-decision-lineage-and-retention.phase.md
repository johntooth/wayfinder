# Phase — H3 Decision Lineage, Retention and the Case Audit Page

- **Status**: Awaiting review
- **Version**: not bumped on the fork; set when sent upstream (upstream bump: MINOR — new feature; **no migration**, jsonb only)
- **PRD**: `docs/development/prd/flow-handoffs-and-decision-lineage.prd.md`
- **ADRs**: ADR-077 §1, §5, §6
- **Sequence**: thread H3 of `_delivery-plan-analyse-then-handoffs.md`; after H2

## 1. Problem

A decision records nothing about the flows, approvals, documents and knowledge behind it, and the
retention sweep can delete the messages, observations and runs that the final approver or an auditor
needs to trace the request.

## 2. Goals

- Lineage locked into `record_snapshot.lineage` on decision.
- Every session in a decided lineage that spans a handoff, the deciding session included, is excluded
  from every session-scoped retention target (messages, observations, audit rows, session runs). A
  decision in a session with no handoffs keeps today's retention.
- Case audit / Decision lineage page, showing full sessions where the viewer has access and payload,
  outcome and hashes where they do not.

## 3. Non-goals

- Superseded contributions (H5 adds them to lineage when change requests exist).
- Cross-organisation views (H7).

## 4. Approach

At decision, `decide-approval.ts` calls a pure `buildDecisionLineage` over handoff rows, approvals,
uploads, generated documents, analyse runs and knowledge records and stores it in
`record_snapshot.lineage`. The retention sweep's excluded session ids, which today come from legal holds
(`heldSessionIds`), also include every session named in a decided lineage that contains at least one
handoff. Decisions are never swept, so
those sessions are kept as long as the decision.

## 5. Key entities / files

- `packages/domain/src/entities/decision-lineage.ts` (new) — `buildDecisionLineage`, lineage membership
- `packages/application/src/use-cases/approvals/decide-approval.ts` — lineage on decision
- `packages/application/src/use-cases/retention/apply-retention-policies.ts` — lineage exclusion
- Approval and retention repositories — lineage membership query
- `apps/web` — Case audit / Decision lineage page; `case.get`, `case.lineage`, `handoff.listForSession`

## 6. Implementation steps (test-first per CLAUDE.md)

1. Domain tests: `buildDecisionLineage` walks only contributing sessions; lineage is unchanged after
   decision; `unhashed` for uploads without a hash; analyse runs listed with their model stamp.
2. Use-case tests: the sweep skips every session in a decided lineage that spans a handoff, including the
   deciding session; a decided session with no handoffs, and a session in no lineage, are swept as
   before; legal holds behave as before.
3. Adapter test against Postgres: the exclusion holds for each session-scoped target.
4. Implement.
5. Component tests for the Case audit page (full view vs payload-and-hash view).
6. Update `docs/features.md`.

## 7. Acceptance criteria

- [ ] A decision's lineage lists sessions, approvals, handoff hashes, document hashes, analyse runs and knowledge used.
- [ ] Lineage cannot change after the decision.
- [ ] No session-scoped row of a member of a lineage spanning a handoff is swept while the decision exists.
- [ ] The final approver can open each contributing session they have access to, and see payload, outcome and hashes for the rest.

## 8. Playwright e2e

None; covered by domain, use-case, adapter and component tests.

## 9. Migration

None.

## 10. Risks / open questions

- Decided lineages that span a handoff are kept indefinitely, overriding message, observation and run retention for those sessions.
- The excluded-id list grows with decisions; the adapter may need a join instead of an id list. Confirm at build.
