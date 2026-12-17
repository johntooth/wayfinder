# Phase — Approval Governance: Separation of Duties and Decision-Time Checks

- **Status**: Awaiting review
- **Target version**: 0.56.0 (bump: MINOR — new capability; **no migration**)
- **PRD**: `docs/development/prd/approval-governance.prd.md`
- **ADRs**: ADR-078 (separation of duties and decision-time checks), ADR-073 §4
- **Sequence**: phase 7 of 8; `distinctInCase` depends on phase 5; the other rules do not

## 1. Problem

Flow designers cannot stop self-approval or require distinct approvers; decisions on AI evidence do not
re-check it; critical decisions cannot require a recent sign-in.

## 2. Goals

- `separationOfDuties` rules on the approval node: `notRequester`, `notParticipant`,
  `distinctFromNodes`, `distinctInCase`.
- Enforced at assignment, reassignment, off-system nomination and decision.
- Re-verification of analyse-node evidence before a decision.
- Optional `requireRecentSignIn` on the approval node.

## 3. Non-goals

- Platform-wide rules; HMAC on audit rows; notifications.

## 4. Approach

A pure `evaluateSeparationOfDuties(rules, context)` in the domain, called from `suggest-approver.ts`,
`reassign-approval.ts`, `record-off-system-approval.ts` and `decide-approval.ts`. Decision on an analyse
subject calls `ReverifyRunEvidence` (phase 1). The sign-in window reads the auth session's authentication
time through the auth adapter; OIDC/Entra re-authentication uses `max_age`.

## 5. Key entities / files

- `packages/domain/src/entities/separation-of-duties.ts` (new)
- `packages/domain/src/entities/flow-node.ts` — `ApprovalNodeConfig` additions and accessors
- `packages/application/src/use-cases/approvals/` — `suggest-approver.ts`, `reassign-approval.ts`,
  `record-off-system-approval.ts`, `decide-approval.ts`
- `packages/adapters/src/auth/` — authentication-time read and `max_age` re-authentication
- `apps/web` — approval node panel, approval modal messages and sign-in prompt

## 6. Implementation steps (test-first per CLAUDE.md)

1. Domain tests for each rule, including absent config (all off) and test-run bypass.
2. Use-case tests: violating candidates skipped or flagged; violating decision refused with
   `SEPARATION_OF_DUTIES` and audited; re-check results returned before confirm; `REAUTH_REQUIRED` when
   the sign-in is older than the window; certificate signing satisfies it.
3. Implement.
4. Component tests for the panel and modal states.
5. Update `docs/features.md`.

## 7. Acceptance criteria

- [ ] No configured rules → no behaviour change (existing approval tests unchanged).
- [ ] Each rule enforced at both points with a stable code.
- [ ] Re-check outcomes recorded in the decision's audit event.

## 8. Playwright e2e

Group 1 (auth session lifecycle) applies to `requireRecentSignIn`: one spec covering the re-authentication
redirect and return to the approval. Everything else is unit, use-case and component tests.

## 9. Migration

None.

## 10. Risks / open questions

- The step-up check was not explicitly confirmed during planning; it is self-contained and can be dropped.
- Small approver pools can block a flow when rules are on.
