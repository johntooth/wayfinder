# Implementation summary — Split Deployment, Part 1: Backend Extraction and the Trust Gate

- **Phase doc**: `split-backend-extraction.phase.md`
- **ADRs**: ADR-079 (web is UI-only), ADR-081 (zero-trust request gate)
- **Version bump**: MINOR, 0.64.0 → 0.65.0 (new deployment topology and image target; no schema change)
- **Release line**: alpha-4

## What was built

- **Domain**: `decideTrust` (pure allow/deny with reason codes), `OrgBinding`, the workload-assertion constants, the `IWorkloadAssertionVerifier` and `IOrgResolver` ports. `accumulateInsights` and the analyse view types (`AnalyseResult` and friends) moved here from `application` so the UI can import them without `application`.
- **Shared**: `signWorkloadAssertionToken` / `verifyWorkloadAssertionToken` (HMAC-SHA256 over Web Crypto, so it runs in Next middleware). The UI-only helpers web and API both use moved into `shared/web-contract`.
- **Adapters**: `HmacWorkloadAssertionVerifier` (current and previous secret), `HmacWorkloadAssertionSigner` (for workers and Lambda), `SingleOrgResolver`.
- **API (`apps/api`)**: the whole backend moved from `apps/web` — tRPC routers, Better Auth, the 31 route handlers, the container, the workers and the CLI — into one process behind `requestTrustGate`. `GET /health` is the only route ahead of the gate. The scheduler tick is in-process (`InProcessTickFirer`); `SCHEDULER_TICK_SECRET` and `WEB_BASE_URL` are retired. New env: `WORKLOAD_ASSERTION_SECRET` (required, ≥16 chars), `WORKLOAD_ASSERTION_SECRET_PREVIOUS`.
- **Web (`apps/web`)**: UI only. Middleware signs a 60-second assertion and proxies `/api/*`; the SSR tRPC client (`httpBatchLink` + superjson) forwards cookies and signs each call; the principal comes from a new `user.viewer` procedure. The web package no longer depends on `application`, `adapters`, `drizzle-orm`, pino or OpenTelemetry, and reads no backend secret.
- **Packaging**: `runtime-web` Dockerfile target (built with `pnpm deploy --prod`), published as `:<version>-web` with a Trivy scan; `docker-compose.prod.yml` splits the web and api environments; env examples, `restart.sh`, README, the five deployment guides and `upgrading.md` updated; e2e workflow starts the API as well as the web app.
- **Lambda**: handlers re-pointed at the moved container; the scheduler gets a tick function (the web endpoint it POSTed no longer exists); the stack gives the web function `API_INTERNAL_URL` and both functions the assertion secret.

## Spike result (acceptance criterion)

On Next 15.5.29, `NextResponse.rewrite` with added request headers streamed an SSE response unbuffered (chunks arrived 400 ms apart); cookies and the injected headers reached the upstream. A later check against a header-echo upstream showed `x-forwarded-for` reaching the API (a client-supplied value passes through; with none, the connecting address is set) and a client-supplied `x-wayfinder-host` being overwritten with the real host.

## Files

- **Created**: `domain` `trust-decision`, `org-binding`, `workload-assertion`, `analyse-result-view`, the two ports; `shared` `workload-assertion-token`; `adapters/src/trust/*`; `apps/api` `gate/*`, `http/fetch-bridge.ts`, `http/routes.ts`, `app.ts`, `lib/http-cookies.ts`, `lib/scheduler/scheduler-tick.ts`, `lib/container-admin-use-cases.ts`, `vitest.config.ts`; `apps/web` `lib/workload-assertion.ts`, `lib/api-connection.ts`, `trpc/app-router.ts`, `trpc/router-types.ts`, `web-dependency-boundary.test.ts`; `deploy/lambda/handlers/tick-scheduler.ts`. Each with its test.
- **Moved** (`git mv`, then edited): the web `server/`, container family, backend libs and 31 route handlers into `apps/api/src`; `accumulate-insights` into `domain`; seven shared UI libs into `shared/web-contract`.
- **Deleted**: web `instrumentation.ts`, web container tests, the HTTP tick firer and `/api/internal/scheduler/tick`, the old API `routes/` and `container.ts`.
- **Modified**: `Dockerfile`, `docker-compose.prod.yml`, `.github/workflows/{ci,e2e,publish}.yml`, `validate.sh` (container path), `scripts/check-guide-env-coverage.mjs` (one schema now), env examples, `restart.sh`, README, the setup guides, `upgrading.md`, ADR-079/081 status, `deploy/lambda/*`.

## Migrations

None. The control-plane tables and `migrate --all-orgs` belong to Part 2 (0.66.0), as the phase doc §4 says.

## Tests

- domain 1772, shared 122, application 2136, adapters 1563, api 727, web 1271 (including the new dependency-boundary test), Lambda unit and stack tests 21 — all passing. Typecheck and lint pass for every package, and `next build` and the API build succeed.
- `./validate.sh` exits 0. Its database-dependent checks (drizzle-kit check, upgrade rehearsal) and the OSV and Semgrep scans were skipped: no `DATABASE_URL`, and the scanners are not installed or reachable here.
- Run by hand: the API and the built web app together against a Postgres without the `vector` extension (the container has none). Unsigned requests to the API port get 401; the same call through web reaches the API with a verified `web` workload; a public tRPC procedure (`settings.getBranding`, `user.viewer`) answers through the proxy. Sign-in, chat streaming and a full session were **not** exercised end to end, since the migrations need pgvector.
- **E2E**: no new spec. No existing spec referenced the retired tick endpoint or a moved health check. The e2e workflow now starts the API next to the web app. The suite was not run here; it runs in CI.
- Lambda integration tests (`test:integration`) need a Postgres with pgvector and were not run; they run in the `deploy-lambda` CI job.

## Deviations from the phase doc

- **tRPC and Better Auth use the fetch handlers through an Express bridge** (`bridgeRouteHandler`), not tRPC's Express adapter, so the 31 existing handlers and their tests were reused unchanged.
- **`/api/trpc/*` is on the gate's public allowlist** (ADR-081 amended). The login, setup and registration pages call public tRPC procedures before a session exists, so a session requirement at the gate would have denied them. Workload and org checks still apply; each procedure is `publicProcedure` or `authenticatedProcedure` and refuses a missing session itself. The first running web-to-API request found this; the phase doc's "denied on every non-public route" holds with tRPC counted as public at the gate.
- **Web OpenTelemetry instrumentation is dropped**; the web tier has no telemetry of its own. Container error persistence and the first-run setup link moved to the API's `index.ts`.
- **The health payload moved to `GET /health/details`** (behind the gate); `GET /health` answers `{ ok: true }`.
- **`shared` gained a `@wayfinder/domain` dependency, an `ai` dependency and the `web-contract` files**; web imports of application types now come from `domain` or are read off the router (`trpc/router-types.ts`).
- **API alias renamed `@/` → `~api/`** so the web typecheck can resolve API sources for the `AppRouter` type.
- **`runtime-web` still contains `drizzle-orm` and `postgres` packages**: `better-auth` lists them as optional peers and pnpm installs them. They are not imported by the web code and are absent from the built output (checked), but they are in the image's `node_modules`.
- **Lambda**: the API function URL is buffered, so streaming routes served by it (chat turns, session events) are delivered whole on that topology. The doc keeps them on the always-on service. The web function still receives the database environment it no longer uses.

## Not verified

- The `runtime-web` image was **not built** (no Docker daemon here). The same `pnpm deploy --prod` output was started with `next start` and ran, but the image's contents are unchecked: the "no LibreOffice, JRE or onnxruntime" criterion holds by construction, not by inspection. `publish.yml` builds and scans it.
- Existing sessions surviving an upgrade from 0.64.0 (cookie name and Better Auth secret are unchanged) was not tested.
- The PKI e2e job relies on the connecting address reaching the API as `x-forwarded-for`; the header test above supports it, the job itself was not run.
