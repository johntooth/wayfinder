# ADR-078 — Separation of Duties Is Approval-Node Config; Decisions Re-check What They Rely On

- **Status**: Proposed (scoped by `approval-governance.prd.md`)
- **Date**: 2026-12-17
- **Builds on**: ADR-018 (approval step and approver resolution), ADR-055 (off-system
  approval nomination), ADR-067/068 (signature methods, signed record), ADR-073 (evidence
  re-checks), ADR-076 (cases), ADR-025/034 (auth methods, OIDC federation)

## Context

`decide-approval.ts` checks that the person deciding is the assigned approver
(`approval.approverUserId === input.decidedByUserId`). No check was found that stops a
requester from approving their own request, or one person approving several contributions
to the same case. Flow designers, not the platform, should decide which of these rules a
flow needs.

The original design also proposed HMAC signatures on audit rows. The audit log is already
append-only at the database (migration `0031_audit_append_only_enforcement.sql`) and
hash-chained (`audit-hash.ts`), and an application-held HMAC key would let the writer forge
its own signatures. It is not adopted.

## Decision

### 1. `separationOfDuties` on the approval node

`ApprovalNodeConfig` gains optional `separationOfDuties`, read through an accessor like its
other settings. Absent means every rule is off, so existing nodes are unchanged.

| Rule | The approver must not be… |
|---|---|
| `notRequester` | the person who raised this approval |
| `notParticipant` | the owner of, or a participant in, this session |
| `distinctFromNodes: nodeId[]` | the approver at the named earlier approval nodes of this flow |
| `distinctInCase` | the approver of any other contribution in the same case (ADR-076) |

### 2. Enforced at assignment and at decision

- **Assignment** (`suggest-approver.ts`, reassignment, off-system nomination): a candidate
  who would break a rule is skipped, or shown to the operator as not allowed.
- **Decision** (`decide-approval.ts`): the hard check. A violation is refused with a stable
  code (`SEPARATION_OF_DUTIES`) naming the rule, and an audit event is written.
- **Test runs** already route an approval to the author (`suggest-approver.ts`); they skip
  these rules and say so in the same modal.

### 3. A decision re-checks the evidence it relies on

When the approval subject is an analyse node's output (directly or through lineage), the
decision runs `ReverifyRunEvidence` (ADR-073 §4) first. Checks that now fail are shown to the
approver before they confirm, and recorded in the decision's audit event.

### 4. Optional step-up check at critical nodes

`ApprovalNodeConfig` gains optional `requireRecentSignIn` (minutes). When set, a decision is
refused unless the approver's session was authenticated within that window; for OIDC/Entra
sign-in the re-authentication uses the provider's `max_age`. The certificate signature
method (ADR-067) already re-authenticates at the signing provider and satisfies the check.

### 5. Unsigned outputs are hashed

Generated documents that are not signed get a SHA-256 when produced. This is decided in
ADR-077 §2 and delivered in thread H2, because lineage needs it first; it is
listed here so the zero-trust set is complete in one place.

## Alternatives considered

- **Platform-wide rules.** Rejected: flows differ; designers decide.
- **HMAC on audit rows.** Rejected: weaker than the existing chain.

## Consequences

- No schema change; config in `app_flow_nodes.config` jsonb.
- Delivered in three threads: §1–§3 without `distinctInCase` or lineage re-checks (A7), §4 (A8),
  `distinctInCase` and re-checks through lineage (H8).
- A flow whose approver pool is small can block itself when rules are on; the assignment-time
  check surfaces that before a decision is attempted.
