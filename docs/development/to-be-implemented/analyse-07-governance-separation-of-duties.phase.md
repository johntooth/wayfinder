# Phase — A7 Governance: Separation of Duties and Evidence Re-check at Decision

- **Status**: Awaiting review
- **Version**: not bumped on the fork; set when sent upstream (upstream bump: MINOR — new capability; **no migration**)
- **PRD**: `docs/development/prd/approval-governance.prd.md`
- **ADRs**: ADR-078 §1–§3 (separation of duties and decision-time checks), ADR-073 §4
- **Sequence**: thread A7 of `_delivery-plan-analyse-then-handoffs.md`; after A3 and A4. The case rule
  (`distinctInCase`) and re-checks through lineage ship in H8.

## 1. Problem

Flow designers cannot stop self-approval or require distinct approvers, and decisions on AI evidence do
not re-check it.

## 2. Goals

- `separationOfDuties` rules on the approval node: `notRequester`, `notParticipant`, `distinctFromNodes`.
- Enforced at assignment, reassignment, off-system nomination and decision.
- A decision whose subject is an analyse node's output in the same session runs `ReverifyRunEvidence`
  (A3) first.

## 3. Non-goals

- `distinctInCase` and re-checks on evidence reached through lineage (H8).
- Recent sign-in (A8).
- Platform-wide rules; HMAC on audit rows; notifications.

## 4. Approach

A pure `evaluateSeparationOfDuties(rules, context)` in the domain, called from `suggest-approver.ts`,
`reassign-approval.ts`, `record-off-system-approval.ts` and `decide-approval.ts`. The rule set is a union
type so H8 adds `distinctInCase` without changing callers. A decision on an analyse subject calls
`ReverifyRunEvidence`; failing checks are returned before confirm and recorded in the decision's audit event.

## 5. Key entities / files

- `packages/domain/src/entities/separation-of-duties.ts` (new)
- `packages/domain/src/entities/flow-node.ts` — `ApprovalNodeConfig.separationOfDuties` and accessor
- `packages/application/src/use-cases/approvals/` — `suggest-approver.ts`, `reassign-approval.ts`,
  `record-off-system-approval.ts`, `decide-approval.ts`
- `apps/web` — approval node panel rules, approval modal refusal and re-check messages

## 6. Implementation steps (test-first per CLAUDE.md)

1. Domain tests for each rule, including absent config (all off) and test-run bypass.
2. Use-case tests: violating candidates skipped or flagged; violating decision refused with
   `SEPARATION_OF_DUTIES` naming the rule and audited; re-check results returned before confirm and
   recorded in the audit event.
3. Implement.
4. Component tests for the panel and modal states.
5. Update `docs/features.md`.

## 7. Acceptance criteria

- [ ] No configured rules → no behaviour change (existing approval tests unchanged).
- [ ] Each rule enforced at assignment and at decision with a stable code.
- [ ] Test runs skip the rules and say so.
- [ ] Re-check outcomes recorded in the decision's audit event.

## 8. Playwright e2e

None; covered by domain, use-case and component tests.

## 9. Migration

None. Config lives in `app_flow_nodes.config` jsonb.

## 10. Risks / open questions

- Small approver pools can block a flow when rules are on; assignment-time checks surface this early.
