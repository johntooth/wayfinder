# Phase — A8 Governance: Recent Sign-in at Critical Approvals

- **Status**: Implemented
- **Version**: not bumped on the fork; set when sent upstream (upstream bump: MINOR — new capability; **no migration**)
- **PRD**: `docs/development/prd/approval-governance.prd.md`
- **ADRs**: ADR-078 §4
- **Sequence**: thread A8 of `_delivery-plan-analyse-then-handoffs.md`; after A7 (shares the approval node panel)

## 1. Problem

Critical decisions cannot require that the approver signed in recently.

## 2. Goals

- Optional `requireRecentSignIn` (minutes) on the approval node.
- A decision from an older sign-in is refused with `REAUTH_REQUIRED`, and the approver is sent to sign in
  again and returned to the approval.
- OIDC/Entra re-authentication uses the provider's `max_age`.
- The certificate signature method (ADR-067) satisfies the check.

## 3. Non-goals

- Step-up for anything other than approval decisions.

## 4. Approach

The sign-in window reads the auth session's authentication time through the auth adapter.
`decide-approval.ts` compares it with the node's window before any other decision work. The web app
catches `REAUTH_REQUIRED`, starts re-authentication with `max_age` for OIDC/Entra or the configured
method otherwise, and returns to the approval.

## 5. Key entities / files

- `packages/domain/src/entities/flow-node.ts` — `ApprovalNodeConfig.requireRecentSignIn` and accessor
- `packages/domain/src/ports/` — authentication-time read on the auth port
- `packages/application/src/use-cases/approvals/decide-approval.ts`
- `packages/adapters/src/auth/` — authentication-time read and `max_age` re-authentication
- `apps/web` — approval node panel field, sign-in prompt and return path

## 6. Implementation steps (test-first per CLAUDE.md)

1. Domain tests: window accessor; absent means off; test runs skip it and say so.
2. Use-case tests: `REAUTH_REQUIRED` when the sign-in is older than the window; certificate signing
   satisfies it; the refusal is audited.
3. Adapter tests: authentication time read; `max_age` set on the OIDC/Entra request.
4. Implement.
5. Component tests for the panel field and the prompt.
6. Playwright spec (below).

## 7. Acceptance criteria

- [ ] With no window set, approval behaviour is unchanged.
- [ ] A decision from a sign-in older than the window is refused with `REAUTH_REQUIRED` and audited.
- [ ] After re-authentication the approver is back on the same approval and can decide.
- [ ] Certificate signing satisfies the check.

## 8. Playwright e2e

Group 1 (auth session lifecycle): one spec covering the re-authentication redirect and the return to the
approval. Everything else is unit, use-case and component tests.

## 9. Migration

None.

## 10. Risks / open questions

- Providers that ignore `max_age` cannot force a fresh sign-in; the adapter reports the authentication
  time it receives and the check uses that.

## 11. Change summary (approved)

Approved as part of the delivery plan's approved change summary (§8 of `_delivery-plan-analyse-then-handoffs.md`).

- **Goal** — a flow designer can require that whoever decides a critical approval signed in recently, and an approver
  whose sign-in is too old is sent to sign in again and brought back to the approval.
- **Business rules**
  - An approval node may set `requireRecentSignIn` (whole minutes). Absent means no requirement.
  - A decision made on a sign-in older than the window is refused with `REAUTH_REQUIRED`, and the refusal is audited
    as `approval.reauth_required`.
  - A decision carrying a certificate signature, or an off-system nomination, is exempt.
  - A test run skips the requirement, and the modal says so.
  - A session that cannot be read counts as not recent.
- **UI** — "Require a sign-in within the last (minutes)" in the approval step's editor; in the decision modal a notice
  and a "Sign in again" button in place of Confirm; the approvals page reopens the decision after sign-in.
- **Database & migration** — none; the window lives in the node's config.
- **Out of scope** — sending `max_age` to the provider per request (see deviations); the provider's `auth_time` claim.
- **Deviations** — Better Auth's generic OAuth plugin only sends authorization parameters fixed at configuration, so
  `max_age` is not sent per request. Re-authentication ends the session (through the provider's end-session endpoint
  when it has one) and the person signs in again. The authentication time is when Wayfinder issued the session
  (`core_sessions.created_at`), not the provider's `auth_time`, so a silent single sign-on re-login also satisfies it.
- **Version** — upstream bump: MINOR (new capability). Not bumped on the fork.
