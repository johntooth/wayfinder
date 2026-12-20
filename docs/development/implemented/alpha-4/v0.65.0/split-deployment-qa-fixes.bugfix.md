# Bug fix — split deployment QA findings (0.65.0)

Fixes found by QA on the split-deployment change (PR #42) before it merges. No
version bump: 0.65.0 is unreleased and these land on the same change.

## Approved change summary

The remediation commits onto the split-deployment branch. The lockfile is
synced, the web tier's proxy no longer truncates uploads at 10 MB or drops slow
requests at 30 s, compose mounts the signing trust anchors on the service that
signs, the API crashes on a fatal error again, and the Lambda API function
streams with the same 300 s budget as a chat turn.

- **Fatal error in the API.** Meant to be recorded and then crash, so the
  supervisor restarts it. Was: recorded, and the process kept running. Now:
  logged (waiting up to 2 s for the write), then exit code 1.
- **Request body through the web proxy.** Meant to be bounded only by each
  route's own limit. Was: truncated at 10 MB. Now: the proxy allows 100 MB.
- **Idle proxied request.** Meant to survive a chat turn's budget. Was: dropped
  after 30 s. Now: 300 s.
- **Deviation:** the Lambda workload assertion secret stays in the function
  environment. Nothing reads a secret at runtime on Lambda today, and the
  OpenNext web handler has no hook to do so.

## Root cause diagnosis (verified)

| # | Symptom | Root cause |
|---|---|---|
| 1 | `pnpm install --frozen-lockfile` fails, so every CI job fails at install | `cors` and `@types/cors` were removed from `apps/api/package.json`; `pnpm-lock.yaml` still lists them |
| 2 | Uploads over 10 MB (context docs and session uploads allow 20 MB, flow imports 50 MB) fail | All of `/api/*` now passes through Next middleware. Next 15.5 buffers a middleware request body and keeps only the first `experimental.middlewareClientMaxBodySize` bytes, 10 MB by default (`next/dist/server/body-streams.js`) |
| 3 | A non-streaming route that waits more than 30 s on a model call fails | A middleware rewrite to an external origin goes through Next's `http-proxy` with `proxyTimeout: config.experimental.proxyTimeout \|\| 30000`, a socket idle timeout (`next/dist/server/lib/router-utils/proxy-request.js`) |
| 4 | Built-in signature validation sees no trust anchors under `docker-compose.prod.yml` | The `./trust:/app/trust:ro` volume is still on `web`; the signing engine (`packages/adapters/src/signing/built-in-engines.ts`) runs in `api` |
| 5 | After an uncaught exception the API keeps running in an unknown state | `apps/api/src/index.ts` registers `uncaughtException` / `unhandledRejection` listeners that only log. In Node, a listener replaces the default crash. Under Next the same code was safe because Next owns the process |
| 6 | On Lambda, chat turns arrive in one block and are cut at 60 s; the event stream never completes | The API function, which now serves every `/api/*` route, has a `BUFFERED` Function URL and a 60 s timeout. `@codegenie/serverless-express` cannot stream |

## Reproduction

1. `pnpm install --frozen-lockfile` on the branch: `ERR_PNPM_OUTDATED_LOCKFILE`.
2. Upload a 15 MB context document through the web origin: Next logs
   `Request body exceeded 10MB`, and the API rejects the truncated multipart body.
3. Call the template draft route with a model that takes over 30 s: the proxy
   aborts the upstream socket.
4. `docker compose -f docker-compose.prod.yml config`: `api` has no `/app/trust` mount.
5. Throw inside a timer in the API process: it logs and keeps serving.
6. Deploy the Lambda stack and send a chat turn: the response is buffered.

## Fix plan

1. Regenerate the lockfile.
2. and 3. Set `experimental.middlewareClientMaxBodySize` (100 MB) and
   `experimental.proxyTimeout` (300 s) in `apps/web/next.config.ts`, guarded by
   a test against the largest fixed upload limits and the turn budget.
4. Move the trust volume to `api`, guarded by a compose test.
5. Extract `installFatalErrorHandlers`: log with a bounded wait, then exit 1.
6. Replace the serverless-express API handler with a streaming handler. It
   serves the Express app on a loopback port once per execution environment and
   pipes each response into `awslambda.streamifyResponse`. The API Function URL
   becomes `RESPONSE_STREAM` with a 300 s timeout. Update the Lambda guide,
   including the always-on SSE service, which now runs `web` beside an `api`
   with its workers off.

## Implementation summary

| # | Fix applied | Regression test |
|---|---|---|
| 1 | Lockfile regenerated (13 stale lines removed) | `pnpm install --frozen-lockfile` in CI |
| 2, 3 | `next.config.ts`: `experimental.middlewareClientMaxBodySize` 100 MB, `experimental.proxyTimeout` 300 s | `apps/web/src/next-config.test.ts` |
| 4 | Trust volume moved from `web` to `api`; `document-signatures.md`, `setup-aws.md`, `setup-azure.md` now name the api container | `packages/adapters/src/signing/trust-anchors-mount.test.ts` |
| 5 | `installFatalErrorHandlers` (`apps/api/src/lib/fatal-error-handlers.ts`): log with a 2 s bound, then exit 1 | `apps/api/src/lib/fatal-error-handlers.test.ts` |
| 6 | `deploy/lambda/handlers/stream-bridge.ts` plus a rewritten `api.ts`: Express on a loopback port, each Function URL event replayed with `fetch`, the body piped into `awslambda.streamifyResponse`. API Function URL `RESPONSE_STREAM`, timeout 300 s. `@codegenie/serverless-express` removed. Lambda guide and README updated | `handlers/stream-bridge.test.ts`, two new stack assertions, the api handler integration test rewritten for the stream |

### Found during the fix

- **7 — certificate sign-in redirected to the API's internal address.** Next's
  external rewrite proxies with `changeOrigin: true`, so the API saw
  `Host: api:3001` over `http`. The certificate route builds its redirect and
  the cookie's `Secure` flag from `request.url`. The web middleware now forwards
  the browser's protocol as `x-wayfinder-proto`, and the fetch bridge builds
  `request.url` from `x-wayfinder-host` (bound to the signed assertion by the
  gate) and that protocol. Guarded by new cases in `middleware.test.ts` and
  `fetch-bridge.test.ts`.

### E2E

None added. None of the fixes falls in the six groups of `e2e-test-policy.md`;
the unit tests above are the guard. The existing suite, which CI runs on the
pull request, covers certificate sign-in and uploads end to end.

### Known limitations

- On Lambda, the workload assertion secret is still resolved into the
  functions' environment at deploy time. Nothing on Lambda reads a secret at
  runtime, and the OpenNext web handler offers no hook to do so.
- OpenNext proxies the web function's rewrites itself. Whether it honours the
  two `next.config` proxy settings is unverified.
- An admin-raised session upload limit above 100 MB meets the proxy cap.
- The real `awslambda.streamifyResponse` framing is only proven by a deployed
  invocation. The handler was smoke-tested locally with the runtime stubbed:
  `/health` answered 200 and an unsigned route 401, both through the stream.
- `FLOW_MEMORY_ENABLED` parses with `z.coerce.boolean()`, so the string
  `"false"` enables it. This predates the split and is not changed here; the
  Lambda guide tells operators to leave it unset.
