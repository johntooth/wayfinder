# PRD — Approval Governance: Separation of Duties and Decision-Time Checks

- **Status**: Draft
- **Date**: 2026-12-17
- **Author**: Claude Code, drafted for the repo owner's review
- **Version**: not bumped on the fork; set when sent upstream (MINOR per thread). Threads: `to-be-implemented/_delivery-plan-analyse-then-handoffs.md`

## 1. Problem

An approval checks that the person deciding is the assigned approver, but nothing lets a
flow designer say that the requester may not approve their own request, or that the same
person may not approve two contributions to one case. A decision that rests on AI evidence
does not re-check that evidence before it is made, and sensitive approvals cannot ask for a
recent sign-in.

## 2. Users / Personas

- **Flow designer** — chooses the separation-of-duties rules a flow needs.
- **Approver** — is told before deciding when a rule or a re-check affects them.
- **Auditor** — sees that each rule was enforced and that evidence was re-checked.

## 3. Goals

- A flow designer can turn on, per approval node: not the requester; not a participant;
  distinct from named earlier approval nodes; distinct within the case.
- Rules are enforced when an approver is assigned and again when they decide.
- A decision whose subject rests on analyse-node evidence re-checks that evidence first.
- A designer can require a recent sign-in for a node's decisions.

## 4. Non-goals

- Platform-wide separation-of-duties rules.
- HMAC signatures on audit rows (the audit hash chain already provides tamper evidence).
- Notifications.

## 5. Key entities

| Entity | Lives in | New / existing | Notes |
| ------ | -------- | -------------- | ----- |
| `ApprovalNodeConfig` | `packages/domain/src/entities/flow-node.ts` | existing | gains `separationOfDuties`, `requireRecentSignIn` |
| `SeparationOfDutiesRules` | `packages/domain/src/entities/separation-of-duties.ts` | new | pure rule evaluation |

## 6. User stories

1. As a flow designer, I can tick "approver must not be the requester" on an approval node.
2. As a flow designer, I can require that a node's approver differs from the approver of an earlier node, or of any other contribution in the case.
3. As an operator, I am told at assignment when a candidate approver is not allowed.
4. As an approver, I see when evidence behind the subject no longer checks out, before I decide.
5. As an approver at a critical node, I am asked to sign in again if my sign-in is too old.

## 7. Pages / surfaces affected

- Flow editor — approval node panel: separation-of-duties rules, recent sign-in window.
- Approval modal / inbox — rule refusals, re-check results, sign-in prompt.
- tRPC: `approval.decide` returns `SEPARATION_OF_DUTIES` / `REAUTH_REQUIRED` errors.

## 8. Database changes

None. Config lives in `app_flow_nodes.config` jsonb.

## 9. Architectural decisions

- ADR-078 — separation of duties is approval-node config; decisions re-check what they rely on.
- Assumes ADR-018, ADR-055, ADR-067, ADR-073, ADR-076.

## 10. Acceptance criteria

- [ ] With no rules configured, approval behaviour is unchanged.
- [ ] Each rule refuses a violating decision with `SEPARATION_OF_DUTIES` naming the rule, and writes an audit event.
- [ ] Assignment, reassignment and off-system nomination skip or flag violating candidates.
- [ ] Test runs skip the rules and say so.
- [ ] A decision on analyse-node output runs `ReverifyRunEvidence` and shows failing checks before confirming.
- [ ] With `requireRecentSignIn` set, a decision from an older sign-in is refused with `REAUTH_REQUIRED`; certificate signing satisfies it.

## 11. Out of scope / future work

- Group-level approval quorums.

## 12. Risks / open questions

- Small approver pools can block a flow when rules are on; assignment-time checks surface this early.
- Delivery is split: `notRequester`, `notParticipant`, `distinctFromNodes` and same-session re-checks
  ship after Analyse (A7); recent sign-in follows (A8, confirmed 2026-12-17); `distinctInCase` and
  re-checks through lineage ship after Handoffs (H8), because they need cases.
