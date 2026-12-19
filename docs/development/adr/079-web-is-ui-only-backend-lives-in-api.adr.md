# ADR-079 — `apps/web` Is UI-Only; the Backend Lives in `apps/api`

- **Status**: Proposed (scoped by `split-deployment-and-shared-org-backend.prd.md`)
- **Date**: 2026-12-19
- **Builds on**: ADR-001 (hexagonal), ADR-003 (monorepo), ADR-012 (tRPC SSR
  prefetching), ADR-046 (container image distribution), ADR-056 (Lambda topology)
- **Prerequisite for**: ADR-080 (org-routed backend), ADR-081 (zero-trust gate)

## Context

`apps/web` is both the UI and most of the backend. It hosts the tRPC routers
(`src/server`), Better Auth, chat streaming, documents, signing, triggers and 32
route handlers, and it builds the full adapter graph in `src/lib/container*.ts`
(~3,100 lines). `apps/api` runs only the scheduler, workers and webhooks. Both
ship in one image, with the command choosing the process (ADR-046 §1).

So the publicly exposed process holds the database credentials, every
integration secret and every adapter. The UI can't be scaled, released or placed
on the network separately, and the backend can't become org-aware (ADR-080)
while half of it runs inside Next.js.

## Decision

### 1. All backend surfaces move to `apps/api`

tRPC routers and context, Better Auth, every `app/api/**` route handler, and the
container wiring move to `apps/api`. They are served by Express, using tRPC's
Express adapter and Better Auth's Node handler. Verify both against the versions
in `node_modules` at build time. The scheduler's HTTP tick
(`/api/internal/scheduler/tick`) is removed: the scheduler and the use case now
run in the same process, so the scheduler calls it directly. That retires
`SCHEDULER_TICK_SECRET`.

### 2. `apps/web` is Next.js with SSR and no backend

`apps/web` keeps the App Router, SSR and ADR-012 prefetching. The server-side
tRPC caller becomes an HTTP client to the API that forwards the user's cookies
and a workload assertion (ADR-081). Web depends on `@wayfinder/shared` and uses
a **type-only** import of the API's `AppRouter`. It does not depend on
`@wayfinder/application` or `@wayfinder/adapters`. This is a deliberate
exception to the CLAUDE.md rule that apps import those packages: a UI-only app
has nothing to wire. A test enforces it.

### 3. The browser stays same-origin

A Next.js rewrite proxies `/api/*` to `API_INTERNAL_URL`. The browser keeps
calling the same paths on the same origin, so cookies, CSRF posture and
`BETTER_AUTH_URL` are unchanged and no CORS is needed. The API need not be
publicly reachable. Edge middleware keeps its cookie-presence redirect only;
real session checks stay at the API.

### 4. Images: the default stays, a thin web target is added

The default image still runs `web`, `api` and `migrate` by command, so
`docker-compose.prod.yml` and every cloud guide keep working. Only `web` gains
`API_INTERNAL_URL` and the workload assertion secret. A new `runtime-web`
Dockerfile target, published as `:<version>-web`, contains only the built web
app: no LibreOffice, JRE, DSS jar or onnxruntime.

## Alternatives considered

- **Separate images, nothing moves.** Cheap, but web would still hold every
  secret and the backend could not become org-aware. Rejected.
- **Static export.** Hostable on any CDN, but loses SSR prefetching (ADR-012)
  and server-side middleware. Rejected for now.
- **Browser calls the API cross-origin.** Needs CORS, a shared cookie domain
  and a public API. Rejected in favour of the same-origin rewrite.

## Consequences

**Positive**

- A compromised web process yields no database or integration credential.
- UI and backend scale and release separately, and the API can sit on a private
  network.
- The backend is in one process, which ADR-080 and ADR-081 need.

**Negative**

- Every SSR page makes an extra network hop.
- The rewrite proxy must stream SSE chat without buffering. This must be proven
  before the move.
- A large file move. `deploy/lambda` handlers wired against the web container
  must follow it (the `deploy-lambda` CI job catches drift).
