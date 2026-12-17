# Implementation summary — A7 Governance: Separation of Duties and Evidence Re-check at Decision

- **Phase doc**: `analyse-07-governance-separation-of-duties.phase.md`
- **ADRs**: ADR-078 §1–§3, ADR-073 §4
- **Upstream version bump**: MINOR (new capability, no migration). Not bumped on the fork.
- **Release line**: alpha-4

## What was built

- Domain: `separationOfDuties` on the approval node's config with its accessor, and the pure
  `evaluateSeparationOfDuties` over a context of candidate, requester, participants and earlier approvers (people are
  matched by account or by email, so an approver assigned by address is still recognised). A new stable domain code,
  `SEPARATION_OF_DUTIES`, answered as forbidden over tRPC and HTTP.
- Application: `SeparationOfDutiesCheck` gathers that context (and skips test runs); `DecisionGovernance` holds the
  decision-time check, which audits a refusal, and the evidence re-check, which runs `ReverifyRunEvidence` when the
  subject is an analyse step. `SuggestApprover` drops a barred suggestion and returns a notice; `ConfirmAndSend` and
  `ReassignApproval` refuse a barred approver; `DecideApproval` refuses a barred decider (off-system nominations are
  held against the assigned approver) and records the re-check in `approval.decided`. `GetDecisionChecks` tells the
  approver both before they confirm.
- Web: the rules in the approval step's editor (`approval-separation-settings.tsx`, form-to-config mapping), the
  `approval.decisionChecks` query, a notice in the approver picker, the checks in the decision modal with confirm held
  while a rule bars the approver, and the domain code carried to the client by the tRPC error.

## Files

- **Created**: domain `separation-of-duties.ts`; application `separation-of-duties-check.ts`,
  `decision-governance.ts`, `get-decision-checks.ts` (+ tests); web `approval-separation-settings.tsx`,
  `decision-checks-model.ts` (+ test), `decision-checks-notice.tsx`, `approval-config-mapping.test.ts`,
  `trpc-errors.test.ts`.
- **Modified**: `flow-node.ts`, `approval-record.ts`, `domain-error.ts`, `suggest-approver.ts`,
  `confirm-and-send.ts`, `reassign-approval.ts`, `decide-approval.ts`, the approvals test doubles, approval
  container wiring, extraction container (exposes `ReverifyRunEvidence`), approval router, `decision-modal.tsx`,
  `approver-picker.tsx`, node-config values and mapping, `docs/features.md`.

## Migrations

None. The rules live in `app_flow_nodes.config`.

## Tests

Domain: each rule, absent config, email matching, accessor. Application: the check (each rule, email-only approver,
test run, refusal wording), suggestion dropped / kept / test-run notice, confirm and reassign refusals, decision
refusal with audit and no state change, off-system nomination, re-check recorded in the audit event and not blocking,
no re-check for rejections or non-analyse subjects, the pre-decision checks and who may ask. Web: rules form-to-config,
decision notice and assignment notice view models, tRPC error code. Domain, application and the whole web `src` suite
were run in full; all packages type-check.

## E2E

None; covered by domain, use-case and model-level tests.

## Known limitations

- Rules are enforced only where the check is wired; an install that does not construct it decides as before.
- A small approver pool can leave a flow with nobody allowed to approve; the notice at assignment surfaces it, but
  nothing predicts it when the flow is saved.
- The re-check does not refuse a decision, by design: it is shown and recorded. It re-reads the run's source
  documents on every look, which the pre-decision query and the decision each do once.
- A verdict can still be corrected after the analysis step has been approved.
- Components are thin and not rendered in a test; their behaviour sits in the tested view models.
- `distinctInCase` and re-checks through lineage arrive in H8.
