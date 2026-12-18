# Phase — H5 Join Deadlines, Missing Contributions and Contribution Change Requests

- **Status**: Awaiting review
- **Version**: not bumped on the fork; set when sent upstream (upstream bump: MINOR — new feature; **no migration**)
- **PRD**: `docs/development/prd/flow-handoffs-and-decision-lineage.prd.md`
- **ADRs**: ADR-076 §5–§6, ADR-077 §1
- **Sequence**: thread H5 of `_delivery-plan-analyse-then-handoffs.md`; after H3 and H4

## 1. Problem

Designers cannot configure what happens when a contribution never arrives, and an endpoint approver cannot
send changes back to a contributing flow.

## 2. Goals

- Optional join deadline using the scheduled node's fields; `missing` status at release.
- `ChangesRequestedTarget` `contribution` kind: reopens the contributing session.
- Re-completion supersedes the prior handoff row; superseded rows stay in lineage.

## 3. Non-goals

- Notifications to the reopened session's owner.

## 4. Approach

The deadline is a schedule row on the existing scheduler; its fire handler releases the join with
`missing` for unfilled slots. Change requests reuse `resolve-change-requests.ts` across sessions and
supersede the prior handoff row on re-completion. `buildDecisionLineage` (H3) includes superseded rows.

## 5. Key entities / files

- `packages/domain/src/entities/contribution-slot.ts` — deadline, `missing`
- `packages/domain/src/entities/approval-record.ts` — `ChangesRequestedTarget` `contribution`
- `packages/domain/src/entities/decision-lineage.ts` — superseded rows
- `packages/application/src/use-cases/scheduling/` — join deadline fire handler
- `packages/application/src/use-cases/approvals/resolve-change-requests.ts`, `decision-routing.ts`
- `apps/web` — join deadline editor, contribution change request in the approval modal

## 6. Implementation steps (test-first per CLAUDE.md)

1. Domain tests: deadline release yields `missing`; branch rules route on `missing`.
2. Use-case tests: deadline releases with `missing`; change request reopens the contributor; re-completion
   inserts a new row beside the superseded one; lineage lists both.
3. Implement.
4. Component tests for the deadline editor and the contribution change request.
5. Update `docs/features.md`.

## 7. Acceptance criteria

- [ ] A missing contribution never leaves a session waiting forever when a deadline is set.
- [ ] Changes requested on a contribution reopen that session; its re-completion supersedes the prior row.
- [ ] Superseded handoff rows remain in lineage.

## 8. Playwright e2e

None; covered by domain, use-case and component tests.

## 9. Migration

None.

## 10. Risks / open questions

- Change requests across flows reopen sessions whose owners may have moved on; ownership follows the
  assignee as resolved now.
