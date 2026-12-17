# Implementation summary — A8 Governance: Recent Sign-in at Critical Approvals

- **Phase doc**: `analyse-08-governance-recent-sign-in.phase.md`
- **ADRs**: ADR-078 §4
- **Upstream version bump**: MINOR (new capability, no migration). Not bumped on the fork.
- **Release line**: alpha-4

## What was built

- Domain: `requireRecentSignIn` on the approval node's config with `recentSignInWindowOf` (a positive whole number,
  otherwise no requirement), `signInIsRecent` in the session policy, the `IAuthenticationTimeReader` port and a stable
  `REAUTH_REQUIRED` code, answered as forbidden over tRPC and HTTP.
- Adapters: `DrizzleAuthenticationTimeReader`, which reads when the approver's session was issued.
- Application: `DecisionGovernance` gains `signIn` (the check, with the test-run skip) and `requireRecentSignIn` (the
  refusal, audited as `approval.reauth_required`). `DecideApproval` takes the auth session id and applies the check
  before the separation rules; a certificate signature or an off-system nomination satisfies it. `GetDecisionChecks`
  reports the sign-in state before the approver confirms.
- Web: the field in the approval step's editor (form-to-config mapping), a notice and "Sign in again" action in the
  decision modal (also taken when the server answers `REAUTH_REQUIRED`), `reauthenticate()` (remember the return path,
  sign out, go to the provider's end-session URL or the login page), the login form returning to the remembered path,
  and the approvals page reopening the decision for `?decide=<approvalId>`.

## Files

- **Created**: domain `authentication-time-reader.ts`; adapters `authentication-time-reader.ts` (+ test); web
  `reauth-return.ts` (+ test), `reauthenticate.ts`, `e2e-fixtures-recent-sign-in.ts`,
  `e2e/phase-governance-recent-sign-in.spec.ts`.
- **Modified**: `flow-node.ts`, `approval-record.ts`, `session-policy.ts`, `domain-error.ts`, ports index,
  `decision-governance.ts`, `decide-approval.ts`, `get-decision-checks.ts` (+ tests), session-auth and approval
  container wiring, approval router, tRPC and HTTP error maps, `decision-modal.tsx`, `decision-checks-model.ts`,
  approvals page and content, `login-form.tsx`, node-config values and approval mapping,
  `approval-separation-settings.tsx`, the e2e seed and the test-only session endpoint (accepts `signedInMinutesAgo`),
  `docs/features.md`.

## Migrations

None. The window lives in `app_flow_nodes.config`; the authentication time is read from `core_sessions.created_at`.

## Tests

Domain: window accessor, `signInIsRecent` (absent time, boundary, future). Adapters: the authentication-time query.
Application: no read when no window is set, recent and stale, unreadable session, test-run skip, refusal audited,
certificate and off-system exemption, order against the separation rules, the pre-decision report. Web: form-to-config
mapping, decision notice view model (including the certificate case), return-path storage. Domain, application,
adapters, API and web suites were run for the changed areas; all packages type-check.

## E2E

One spec, group 1 (auth session lifecycle): `phase-governance-recent-sign-in.spec.ts`. It signs in with a session
minted 60 minutes old against a step requiring 5, expects the "Sign in again" action, follows it to the login page,
and checks the sign-in returns to the approval. Written, not run; CI runs it.

## Known limitations

- `max_age` is not sent to the provider (Better Auth's generic OAuth plugin takes only static authorization
  parameters). Re-authentication signs the person out first; a provider that signs them straight back in silently
  satisfies the check, because the time used is when Wayfinder issued the session, not the provider's `auth_time`.
- The window is not applied to a decision recorded off system or signed with a certificate.
- The return path is held in the browser's session storage, so it is lost if the tab is closed during sign-in.
- The e2e spec stubs the sign-in response; it does not exercise a real provider.
