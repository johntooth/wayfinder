# Phase — H8 Governance: Distinct Approvers Within a Case and Re-checks Through Lineage

- **Status**: Awaiting review
- **Version**: not bumped on the fork; set when sent upstream (upstream bump: MINOR — new capability; **no migration**)
- **PRD**: `docs/development/prd/approval-governance.prd.md`
- **ADRs**: ADR-078 §1–§3, ADR-076, ADR-077
- **Sequence**: thread H8 of `_delivery-plan-analyse-then-handoffs.md`; after A7 and H3; last thread

## 1. Problem

One person can approve several contributions to the same case, and an endpoint decision does not
re-check analyse evidence produced in a contributing session.

## 2. Goals

- `distinctInCase` rule on the approval node, added to A7's rule set.
- Enforced at assignment, reassignment, off-system nomination and decision, like A7's rules.
- A decision re-checks analyse evidence reached through its lineage, not only in its own session.

## 3. Non-goals

- Platform-wide rules.

## 4. Approach

`evaluateSeparationOfDuties` (A7) gains `distinctInCase`, whose context is the deciders of the case's
other contributions, read from the handoff rows and their approvals. At decision, the analyse runs listed
by `buildDecisionLineage` (H3) are re-checked with `ReverifyRunEvidence` before confirm.

## 5. Key entities / files

- `packages/domain/src/entities/separation-of-duties.ts` — `distinctInCase`
- `packages/application/src/use-cases/approvals/` — context loading for case deciders; lineage re-check in `decide-approval.ts`
- `apps/web` — approval node panel option; modal lists re-check results per contributing session

## 6. Implementation steps (test-first per CLAUDE.md)

1. Domain tests: `distinctInCase` against a case with two decided contributions; a session outside any
   case treats the rule as satisfied.
2. Use-case tests: violating candidate skipped; violating decision refused with `SEPARATION_OF_DUTIES`
   naming `distinctInCase`; lineage runs re-checked and their outcomes recorded in the audit event.
3. Implement.
4. Component tests for the panel option and the per-session re-check list.

## 7. Acceptance criteria

- [ ] With `distinctInCase` off, behaviour is unchanged.
- [ ] A person who decided one contribution cannot decide another in the same case when the rule is on.
- [ ] Analyse evidence from every contributing session is re-checked before an endpoint decision.

## 8. Playwright e2e

None; covered by domain, use-case and component tests.

## 9. Migration

None.

## 10. Risks / open questions

- Small approver pools across a case can block the endpoint decision; assignment-time checks surface it.
