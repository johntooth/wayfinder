# Phase — Split Deployment, Part 1: Backend Extraction and the Trust Gate

- **Status**: Implemented in 0.65.0 (see `split-backend-extraction.summary.md`)
- **Target version**: **MINOR**, 0.64.0 → 0.65.0 (new deployment topology and
  image target, no schema change)
- **PRD**: `docs/development/prd/split-deployment-and-shared-org-backend.prd.md`
- **ADRs**: ADR-079 (web UI-only, backend in api), ADR-081 (zero-trust gate)
- **Followed by**: Part 2, the org-routed backend phase (0.66.0)

---

## Approved change summary

Move the whole backend (tRPC, Better Auth, chat streaming, documents, the 32
route handlers) from `apps/web` into `apps/api`, so `apps/web` becomes a
UI-only Next.js app with no database, secrets or adapters. Then make the API
org-aware: it resolves the org from the request host and binds each request to
that org's own database, storage bucket, AI credentials and cache keyspace, so
many orgs share one web fleet and one API fleet without sharing data or AI
context. Every request to the API passes a single zero-trust gate that checks
workload, org and user. The single-image, single-org deployment stays the
reference and behaves exactly as today when no org registry is configured.

**Note applied at approval:** a discrete, practical zero-trust layer (ADR-081),
split across both phases: workload and user checks here, org binding and least
privilege in part 2.

### Goal
- Operators run many orgs on shared infrastructure instead of an instance per org.
- Orgs get isolation they can rely on: no data, RAG content, AI context or traces
  cross between orgs.
- Ops get a thin frontend that can be scaled, released and placed on the network
  separately from the backend.

### Business rules changing
- The org for a request comes only from the request host, never from a
  client-supplied value. An unknown host is rejected before any adapter is built.
- An org-bound request reaches only that org's repositories, event bus, storage,
  AI provider, embeddings/RAG, LangGraph checkpoints and tracing.
- In-process caches are keyed by org, and a miss never falls back across orgs.
- The scheduler and workers run each job inside one org's context.
- No API request is trusted for its network origin. Workload, org and user are
  all proven at the gate.
- With no org registry, the API uses `DATABASE_URL` as today.

### UI / visible behaviour
- No change for single-org end users.
- On a multi-org fleet, each org's host shows its own branding and sign-in methods.
- An unknown host shows a neutral "this workspace isn't available" page.

### Database & migration impact
- Org databases keep today's schema.
- New control-plane tables `admin_org_deployments`, `admin_org_hosts` and
  `admin_platform_audit_events` in a separate, optional database. These are
  additive new tables.
- `migrate --all-orgs` fans out under the existing advisory lock.

### Risks
- Shared process state is the remaining leak surface, so the cross-org leak suite
  gates multi-org mode.
- Connection budget grows with orgs × instances, so a pooler is a prerequisite.
- Partial migration fan-out, contained by per-org schema gating.
- SSR latency from the extra hop.
- Moving Better Auth across processes must keep cookie names, callbacks and
  `BETTER_AUTH_URL` unchanged, or existing sessions are lost.
- Lambda handlers wired against the web container drift when it moves.

### Out of scope
- Pooled RLS tenancy, static export, moving existing deployments onto a fleet,
  a control-plane UI, Lambda topology changes.

### Deviations
- ADR-038 Context item 3 is superseded by ADR-080.
- `apps/web` imports neither `@wayfinder/application` nor `@wayfinder/adapters`
  (ADR-079 §2).
- Docs land on the session branch `claude/ecstatic-ride-7540pc` rather than a
  `docs/<slug>/claude-<username>` branch.

---

## 1. Goal

Make `apps/web` a UI-only Next.js app and put every backend surface behind a
single zero-trust gate in `apps/api`, with single-org behaviour unchanged.

## 2. Approach

Move first, then cut over. Routers, route handlers and container wiring move to
`apps/api` unchanged in behaviour. Web switches from in-process tRPC to an HTTP
client, plus a same-origin middleware proxy. The gate runs in single-org mode: the org
resolver always returns the one binding from `DATABASE_URL`, so checks 1 and 3
of ADR-081 §2 are live, and check 2 is trivially satisfied until part 2.

## 3. What is built

### 3.1 Domain (`packages/domain`)
- `WorkloadAssertion`, `TrustDecision`, `OrgBinding` entities.
- Ports `IWorkloadAssertionVerifier` and `IOrgResolver` (Result pattern).
- Pure `decideTrust(input) → TrustDecision`, covering every reason code.

### 3.2 Adapters (`packages/adapters`)
- `HmacWorkloadAssertionVerifier` and a matching signer (≤ 60 s, audience
  `api`, host-bound, current and previous secret).
- `SingleOrgResolver`: one binding from env for every host.

### 3.3 `apps/api`
- Move `apps/web/src/server/**` and `apps/web/src/lib/container*.ts` in, and
  mount tRPC through the Express adapter.
- Move every `apps/web/src/app/api/**` handler to an Express route at the same
  path. Better Auth goes through its Node handler. Verify both APIs in
  `node_modules`.
- `RequestTrustGate` middleware ahead of every router, plus an explicit public
  allowlist that skips the session check only (sign-in and auth callbacks,
  branding logo, flow inbound trigger). A test fails if any route other than
  `GET /health` is mounted outside the gate.
- Signed inbound webhooks (`/v1/webhooks/n8n/:sessionId`): the HMAC signature
  replaces the workload check (ADR-081 §2.4). In this phase the single org
  resolves for every host and the secret is `N8N_WEBHOOK_SECRET`.
- `GET /health` becomes liveness only (`{ ok: true }`, no container call). The
  current `GetSystemHealth` payload moves behind the gate to
  `GET /health/details`. Compose and cloud-guide health checks keep using
  `/health`.
- The scheduler calls the tick use case in-process, and the
  `/api/internal/scheduler/tick` route is deleted.
- Denials write audit events to the org's `core_audit_log` (ADR-033) with
  reason, host, workload and actor. Single-org mode always resolves an org, so
  the platform audit log (part 2) is not needed here.

### 3.4 `apps/web`
- Server-side tRPC caller → HTTP client that forwards cookies and mints an
  assertion per request, with the browser's host as its host claim. The ADR-012
  prefetch and hydration shape is unchanged.
- `src/middleware.ts` proxies `/api/:path*` to `${API_INTERNAL_URL}/api/:path*`
  with `NextResponse.rewrite(url, { request: { headers } })`, adding a fresh
  assertion to each request (ADR-079 §3). No `next.config.ts` rewrite: it
  cannot add a header signed per request. The assertion is signed with Web
  Crypto so it runs in the middleware runtime.
- Remove `@wayfinder/application` and `@wayfinder/adapters` from dependencies
  and `transpilePackages`, along with now-unused `serverExternalPackages`.
- Type-only import of the API's `AppRouter`, through a workspace
  devDependency on `@wayfinder/api`.
- A test asserts web's dependency list (no `@wayfinder/application` or
  `@wayfinder/adapters`; `@wayfinder/api` only as a devDependency, only via
  `import type`) and that no web source reads `DATABASE_URL`, `MINIO_*`,
  `BETTER_AUTH_SECRET` or AI provider env.

### 3.5 Packaging and deployment
- `Dockerfile`: new `runtime-web` target (no LibreOffice, JRE, DSS or onnx),
  published as `:<version>-web` by `publish.yml`. The default image is unchanged.
- `docker-compose.prod.yml`: `web` gets `API_INTERNAL_URL: http://api:3001`
  and `WORKLOAD_ASSERTION_SECRET`; `api` gets the secret and the auth env;
  `SCHEDULER_TICK_SECRET` and `WEB_BASE_URL` are removed.
- Rename `SCHEDULER_TICK_SECRET` to `WORKLOAD_ASSERTION_SECRET` everywhere it
  is read today: `.env.example`, `.env.min.example.dev`,
  `.env.min.example.prod`, `restart.sh`, `README.md`,
  `.github/workflows/ci.yml`, `.github/workflows/e2e.yml`,
  `deploy/lambda/infra/app.ts` and `deploy/lambda/infra/wayfinder-lambda-stack.ts`.
  `docs/guides/upgrading.md` gets the upgrade note.
- Cloud guides (AWS, Azure, Railway): add `API_INTERNAL_URL`, the API on a
  private network, and optional `:<version>-web`.
- `deploy/lambda`: re-point handlers at the moved container and mint
  assertions. `deploy-lambda` CI stays green.

## 4. Database changes

None.

## 5. Implementation order

1. Spike: prove the middleware proxy (`NextResponse.rewrite` with added request
   headers) streams SSE chat without buffering on the installed Next version.
   Stop and re-plan if it doesn't.
2. Domain entities, ports and `decideTrust`, test first.
3. Assertion signer/verifier and `SingleOrgResolver` adapters, test first.
4. Move the container and routers to `apps/api`, then mount tRPC and Better Auth.
5. Move the route handlers, then add the gate and the mounted-outside-gate test.
6. Switch web to the HTTP client and middleware proxy, and strip its
   dependencies.
7. Move the scheduler tick in-process and retire `SCHEDULER_TICK_SECRET`.
8. Dockerfile target, compose, env examples, guides, Lambda.
9. Full e2e run against the compose topology, then `./validate.sh`.

## 6. Risks / open questions

- SSE buffering through the middleware proxy (step 1 gates the phase).
- Behind the proxy the API's `Host` is internal. The org host comes only from
  the assertion's signed host claim (ADR-080 §1), never from `Host` or
  `X-Forwarded-Host`.
- Type-checking web through the `@wayfinder/api` devDependency must not pull
  backend code into the web build. The dependency test checks the build output.
- Better Auth cookie names, callbacks and `BETTER_AUTH_URL` must be unchanged,
  or existing sessions are lost on upgrade.
- An SSR page that issues many tRPC calls pays the hop on each one. Batch through
  the tRPC HTTP batch link.
- Clock skew beyond 60 s denies requests. The guides call for NTP.

## 7. Acceptance criteria

- [x] SSE chat streams through the middleware proxy (spike result recorded in
      the implementation summary).
- [x] `apps/web` has no `@wayfinder/application` or `@wayfinder/adapters`
      dependency and reads no backend secret (test).
- [x] No API route other than `GET /health` is reachable outside
      `RequestTrustGate` (test), and `GET /health` returns only `{ ok: true }`.
- [x] An n8n webhook with a valid signature and no assertion is accepted; one
      with a bad signature is denied and audited.
- [x] A request whose `Host` or `X-Forwarded-Host` disagrees with the
      assertion's host claim is resolved by the claim, never the header.
- [x] A request without a valid assertion is denied and audited, including one
      sent directly to the API port.
- [x] A request with a valid assertion but no session is denied on every
      non-public route.
- [x] Assertions older than 60 s, for another audience or for another host, are
      denied (unit tests on `decideTrust`).
- [x] Rotation: requests signed with the previous secret are accepted while it
      is configured.
- [ ] Every existing unit, component and e2e test passes. Existing sessions
      survive an upgrade from 0.64.0.
- [x] No file in the repository reads `SCHEDULER_TICK_SECRET`.
- [ ] The `runtime-web` image contains no LibreOffice, JRE or onnxruntime.
- [x] `VERSION` and root `package.json` read `0.65.0`.

---

## Build-time change summary (approved)

Approved at `/build` Step 1 with no notes. Deviations from the doc, accepted:

- The control-plane tables and `migrate --all-orgs` in the approved summary above
  belong to Part 2 (0.66.0); this phase follows §4 (no schema change).
- The full e2e run in §5 step 9 is left to CI (`.github/workflows/e2e.yml`);
  existing specs are amended where the health check or proxy path changes.
- The test-only routes (`/api/test/*`, `dev-login`, `auth/test-session`) move
  with the other handlers and stay behind the gate and out of production.

Build order: spike → domain → adapters → API core → API routes and gate → web
cutover → scheduler → packaging → finish.
