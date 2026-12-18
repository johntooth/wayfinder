# Phase — H1 Cases and Fan-out Handoffs

- **Status**: Awaiting review
- **Version**: not bumped on the fork; set when sent upstream (upstream bump: MINOR — schema change)
- **PRD**: `docs/development/prd/flow-handoffs-and-decision-lineage.prd.md`
- **ADRs**: ADR-075 (cases and flow handoffs), ADR-071
- **Sequence**: thread H1 of `_delivery-plan-analyse-then-handoffs.md`; first Handoffs thread, after the Analyse track

## 1. Problem

A flow cannot start another flow from inside Wayfinder, and sessions in one process are not linked.

## 2. Goals

- `handoff` node with one or more targets in `continue` mode (wait mode is H4).
- Engine-created cases; `case_id` inherited by every handed-off session.
- Target sessions started through `StartUnattendedRun` with `origin: "handoff"`, owned by the resolved assignee.
- Target opt-in (`acceptsHandoffsFrom`) and the `flow:handoff` permission.
- Reference checker code `target_input_missing` (ADR-071).
- Handoff node panel and acceptance setting in the flow editor.

## 3. Non-goals

- Document and knowledge hashes, `carryDocuments` (H2).
- Decision lineage, retention and the Case audit page (H3).
- Joins, slots, wait mode (H4); cross-organisation handoffs (H7); notifications.

## 4. Approach

The handoff node's use case re-runs the reference checker (A1) against the target's current published
version, checks acceptance and permission, then creates the handoff row and calls `StartUnattendedRun`.
Assignee resolution reuses `suggest-approver.ts` modes plus `source_owner`. Access is not granted by the
handoff: `ResolveSessionAccess` is unchanged.

## 5. Key entities / files

- `packages/domain/src/entities/` — `case.ts`, `session-handoff.ts` (new); `flow-node.ts`
  (`HandoffNodeConfig`); `session.ts` (`SessionOrigin` gains `handoff`, `caseId`); `permission.ts`;
  `flow-references.ts` (`target_input_missing`)
- `packages/application/src/use-cases/automation/` — `run-handoff-node.ts` (new), `start-unattended-run.ts`
- `packages/adapters/src/db/schema/wayfinder.ts`, `packages/adapters/src/auth/seed-roles.ts`
- `apps/web` — handoff node panel, acceptance setting; routers `case`, `handoff`

## 6. Implementation steps (test-first per CLAUDE.md)

1. Domain tests: acceptance and permission predicates; `target_input_missing` fixtures.
2. Use-case tests: handoff creates one row and one session with the right owner, origin, case and inputs;
   refused handoff creates nothing and sets `run_error`; source user gets no access through the handoff.
3. Implement domain, use cases, adapters, migration, seed and back-fill.
4. Component tests for the handoff node panel and acceptance setting.
5. Update `docs/features.md`.

## 7. Acceptance criteria

- [ ] Handoff sessions carry `origin: "handoff"`, `trigger_source_id` = handoff id, and `case_id`.
- [ ] A target that does not accept the source refuses before any row is written.
- [ ] Handoff audit events carry `case_id` and join the hash chain.
- [ ] Publish refuses a handoff mapping that names a missing target input.

## 8. Playwright e2e

None; covered by domain, use-case and component tests.

## 9. Migration

Generated, additive:

- New `app_cases` and `app_session_handoffs` (columns per ADR-075 §4, `slot` nullable).
- `app_sessions`: nullable `case_id` (FK `app_cases`, `on delete set null`), index on `case_id`; `origin` gains `handoff`.
- Back-fill `flow:handoff` into the roles that hold `flow:webhook_trigger`.

No destructive or blocking statements.

## 10. Risks / open questions

- Handoffs ship before lineage (H3): a decision made between H1 and H3 records no lineage. `main` is unreleased, so no release carries that gap.
