# Bug fix — trust gate hardening (0.65.0)

Third QA round on the split-deployment change (PR #42), before it merges. No
version bump: 0.65.0 is unreleased and these land on the same change.

## Summary

One header could crash the API. A malformed `x-workload-assertion`, sent by
anyone who can reach the port, threw inside the async trust gate. Express 4 does
not catch that, so the process ended. Now the token decoder never throws. The
verifier returns a Result. The gate, the n8n webhook and `/health/details`
pass any rejection to the error handler, so a dependency that throws fails
closed with a 500. Two smaller gaps are closed alongside it.

- **Malformed assertion header.** Meant to be denied as `ASSERTION_INVALID`
  (401) and audited. Was: an unhandled rejection that ended the API process
  (production installs exit on it since `397a99a`; without the handlers Node's
  default does the same). Now: denied and audited.
- **A gate dependency throws** (org resolver, session lookup, verifier). Meant to
  fail closed. Was: an unhandled rejection, which ends the process. Now: a 500
  from the error handler. The route is never reached.
- **Assertion issued ahead of the API's clock.** Meant to live at most 60 s.
  Was: only `expiresAt - issuedAt` was bounded, so a token dated an hour ahead
  stayed valid for that hour. Now: denied as `ASSERTION_NOT_YET_VALID` when
  issued more than 60 s ahead, the same skew ADR-081 already tolerates the
  other way.
- **Error handler.** Was: echoed the raw error message (database errors
  included) to the caller, and threw if a stream had already sent its headers.
  Now: answers `{ error: { code: "INTERNAL_ERROR" } }`, logs the message, and
  only ends a response whose headers were already sent.

## Root cause diagnosis (verified)

| # | Symptom | Root cause |
|---|---|---|
| 1 | `x-workload-assertion: A.A` ends the API process | `fromBase64Url` pads `"A"` to `"A==="`, and `atob` throws `InvalidCharacterError` on it. The throw escapes `verifyWorkloadAssertionToken`, then `HmacWorkloadAssertionVerifier.verify` (which breaks the Result rule), and rejects the gate's async handler. Express 4.22 ignores a handler's promise, so this is an unhandled rejection |
| 2 | A database or registry outage during the gate's lookups ends the process | Same mechanism: any throw inside the gate, the webhook router or `/health/details` is unhandled |
| 3 | An assertion dated in the future is accepted beyond 60 s | `decideTrust` checks expiry and lifetime but never compares `issuedAt` with now |
| 4 | Internal error text reaches unauthenticated callers | `errorHandler` returned `message` in the body; with 1–2 fixed, gate failures route through it |

## Reproduction

1. `curl -H 'x-workload-assertion: A.A' http://localhost:3001/api/trpc/user.me`:
   the API logs an unhandled rejection and exits.
2. A gate test with an `orgResolver` that throws: the request hangs and vitest
   reports `Unhandled Rejection`.
3. `decideTrust` with `issuedAt: now + 3600, expiresAt: now + 3660`: allowed.

## Fix applied

- `packages/shared/src/workload-assertion-token.ts`: an undecodable segment is
  rejected, not thrown.
- `packages/adapters/src/trust/hmac-workload-assertion.ts`: the verifier turns
  any throw into an error Result.
- `apps/api/src/lib/forward-rejections.ts` (new): hands a rejected async
  handler to `next`. Used by the webhook router and `/health/details`. The gate
  does the same inside its named `requestTrustGateHandler`.
- `packages/domain/src/entities/trust-decision.ts`:
  `ASSERTION_NOT_YET_VALID`, using
  `MAX_WORKLOAD_ASSERTION_CLOCK_SKEW_SECONDS` (60).
- `apps/api/src/middleware/error-handler.ts`: code-only body and a
  `headersSent` guard.
- ADR-081 §2.1 and its Consequences now state the skew rule.
- `docker-entrypoint.sh`: the `api` command's comment now describes the backend,
  not only its workers.

## Regression tests

- `workload-assertion-token.test.ts`: undecodable segments resolve to undefined.
- `hmac-workload-assertion.test.ts`: `verify("A.A")` returns an error.
- `request-trust-gate.test.ts`: the verifier, org resolver or session lookup
  throwing gives a 500 and never reaches the route. An undecodable header is a
  401 and is audited as `ASSERTION_INVALID`.
- `app.test.ts`: an undecodable assertion is a 401, and `/health` still answers
  afterwards.
- `webhooks.test.ts`: a throwing use case gives a 500.
- `trust-decision.test.ts`: denied when issued an hour ahead; allowed when
  issued 60 s ahead.
- `error-handler.test.ts`, `forward-rejections.test.ts`: new.

No e2e spec: none of this falls in the six groups of `e2e-test-policy.md`, and
the unit tests above drive real HTTP against the Express app.
