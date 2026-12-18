# Phase — H4 Contribution Slots, Joins and Wait-for-Result

- **Status**: Awaiting review
- **Version**: not bumped on the fork; set when sent upstream (upstream bump: MINOR — schema change)
- **PRD**: `docs/development/prd/flow-handoffs-and-decision-lineage.prd.md`
- **ADRs**: ADR-076 §1–§4, §6 (contribution slots and joins), ADR-075
- **Sequence**: thread H4 of `_delivery-plan-analyse-then-handoffs.md`; after H1 (merges after H3 by order)

## 1. Problem

An endpoint flow cannot wait for several flows' outcomes, and a flow cannot wait for the flows it handed
off to.

## 2. Goals

- Receiving flows declare `contributionSlots`; handoffs fill slots; one endpoint session per case and slot set.
- Handoff `wait` mode: the source waits for its targets' results.
- Derived `awaiting_contributions` state with per-slot status.
- `contribution` value source; slot status in branch rules, approval subject and templates.
- Reference checker code `target_slot_unknown`.

## 3. Non-goals

- Join deadlines and `missing`, contribution change requests (H5).
- Analysing a case's contributions (H6); cross-organisation handoffs (H7); notifications.

## 4. Approach

Find-or-create the endpoint session inside one transaction that first locks the case row
(`SELECT … FOR UPDATE` on `app_cases`); the partial unique index on `(case_id, to_flow_id, slot)` stops
a slot holding two active contributions. The join holds the session through `pendingExecutions` keyed by
the join node, as a wake-up marker only; slot status is always derived from the handoff rows (ADR-076 §3).
Fan-in and wait mode use the same join code path.

## 5. Key entities / files

- `packages/domain/src/entities/contribution-slot.ts` (new); `flow.ts` / `flow-version.ts` (slots in snapshot)
- `packages/domain/src/entities/field-value-source.ts` — `contribution`
- `packages/domain/src/entities/branch-rule.ts` — slot-status conditions
- `packages/domain/src/entities/flow-references.ts` — `target_slot_unknown`
- `packages/application/src/use-cases/automation/run-handoff-node.ts` — wait mode, joins
- `packages/application/src/services/resolve-field-values.ts` — `contribution` source
- `apps/web` — slots editor, "Awaiting contributions" view

## 6. Implementation steps (test-first per CLAUDE.md)

1. Domain tests: join release rule (required slots filled); branch rules on slot status;
   `target_slot_unknown` fixtures.
2. Use-case tests: wait mode resumes the source with results; a `contribution` source resolves.
3. Adapter test against Postgres: concurrent arrivals for the same slot and for different slots create one
   endpoint session.
4. Implement, then generate the migration.
5. Component tests for the slots editor and the awaiting view.
6. Update `docs/features.md`.

## 7. Acceptance criteria

- [ ] Fan-in and wait-for-result use the same join code path.
- [ ] Two contributions arriving together for one case create one endpoint session.
- [ ] Every contribution records status and decider.
- [ ] Publish refuses a handoff to an unknown slot.

## 8. Playwright e2e

None; no behaviour falls in the six groups. Concurrency is covered by an adapter test against Postgres.

## 9. Migration

Generated: partial unique index `app_session_handoffs (case_id, to_flow_id, slot) WHERE slot IS NOT NULL
AND status NOT IN ('superseded', 'failed')`. The table is new in H1 and may hold rows by now, so the file
declares
`-- data-impact: preserved — rows written before slots exist have a null slot, which the partial index excludes`.

## 10. Risks / open questions

- Without a deadline (H5), a join whose required contribution never arrives waits indefinitely; H5 follows directly.
