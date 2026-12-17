# Phase — Flow Handoffs: Joins, Wait-for-Result and Contribution Change Requests

- **Status**: Awaiting review
- **Target version**: 0.54.0 (bump: MINOR — schema change)
- **PRD**: `docs/development/prd/flow-handoffs-and-decision-lineage.prd.md`
- **ADRs**: ADR-076 (contribution slots and joins), ADR-075, ADR-077
- **Sequence**: phase 5 of 8; depends on phase 4 (`flow-handoffs-fan-out.phase.md`)

## 1. Problem

An endpoint flow cannot wait for several flows' outcomes, a flow cannot wait for the flows it handed
off to, designers cannot configure what happens when a contribution is missing, and an endpoint approver
cannot send changes back to a contributing flow.

## 2. Goals

- Receiving flows declare `contributionSlots`; handoffs fill slots; one endpoint session per case and slot set.
- Handoff `wait` mode: the source waits for its targets' results.
- Derived `awaiting_contributions` state with per-slot status.
- Optional join deadline using the scheduled node's fields; `missing` status at release.
- `contribution` value source; slot status in branch rules, approval subject and templates.
- `ChangesRequestedTarget` `contribution` kind.

## 3. Non-goals

- Cross-organisation handoffs (phase 6).
- Notifications.

## 4. Approach

Find-or-create the endpoint session inside one transaction that first locks the case row
(`SELECT … FOR UPDATE` on `app_cases`); the partial unique index on `(case_id, to_flow_id, slot)` stops
a slot holding two active contributions. The join holds the session through `pendingExecutions` keyed by
the join node, as a wake-up marker only; slot status is always derived from the handoff rows (ADR-076 §3). The deadline
is a schedule row on the existing scheduler; its fire handler releases the join. Change requests reuse
`resolve-change-requests.ts` across sessions and supersede the prior handoff row on re-completion.

## 5. Key entities / files

- `packages/domain/src/entities/contribution-slot.ts` (new); `flow.ts` / `flow-version.ts` (slots in snapshot)
- `packages/domain/src/entities/field-value-source.ts` — `contribution`
- `packages/domain/src/entities/approval-record.ts` — `ChangesRequestedTarget`
- `packages/domain/src/entities/branch-rule.ts` — slot-status conditions
- `packages/application/src/use-cases/automation/run-handoff-node.ts` — wait mode, joins
- `packages/application/src/use-cases/scheduling/` — join deadline fire handler
- `packages/application/src/use-cases/approvals/resolve-change-requests.ts`, `decision-routing.ts`
- `packages/application/src/services/resolve-field-values.ts` — `contribution` source
- `apps/web` — slots editor, join deadline, "Awaiting contributions" view, contribution change request

## 6. Implementation steps (test-first per CLAUDE.md)

1. Domain tests: join release rule (required slots filled; deadline → `missing`); branch rules on slot
   status; reference checker codes `target_slot_unknown`.
2. Use-case tests: concurrent arrivals for the same slot and for different slots create one endpoint
   session; a re-completion after a change request inserts a new row beside the superseded one; wait mode resumes the source with
   results; deadline releases with `missing`; change request reopens the contributor and supersedes the row.
3. Implement.
4. Component tests for the slots editor and the awaiting view.
5. Update `docs/features.md`.

## 7. Acceptance criteria

- [ ] Fan-in and wait-for-result use the same join code path.
- [ ] Every contribution records status and decider.
- [ ] A missing contribution never leaves a session waiting forever when a deadline is set.
- [ ] Superseded handoff rows remain in lineage.

## 8. Playwright e2e

None; no behaviour falls in the six groups. Concurrency is covered by an adapter test against Postgres.

## 9. Migration

Generated: partial unique index `app_session_handoffs (case_id, to_flow_id, slot) WHERE slot IS NOT NULL
AND status NOT IN ('superseded', 'failed')`. The table is new in phase 4 and may hold rows by now, so the
file declares
`-- data-impact: preserved — rows written before slots exist have a null slot, which the partial index excludes`.

## 10. Risks / open questions

- Change requests across flows reopen sessions whose owners may have moved on; ownership follows the
  assignee as resolved now.
