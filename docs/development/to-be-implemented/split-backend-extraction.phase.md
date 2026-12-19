# Phase — Split Deployment, Part 1: Backend Extraction and the Trust Gate

- **Status**: Awaiting review (`/doc-review`)
- **Target version**: **MINOR**, 0.64.0 → 0.65.0 (new deployment topology and
  image target, no schema change)
- **PRD**: `docs/development/prd/split-deployment-and-shared-org-backend.prd.md`
- **ADRs**: ADR-079 (web UI-only, backend in api), ADR-081 (zero-trust gate)
- **Followed by**: `org-routed-backend.phase.md` (0.66.0)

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
- New control-plane tables `admin_org_deployments` and `admin_org_hosts` in a
  separate, optional database. These are additive new tables.
- `migrate --all-orgs` fans out under the existing advisory lock.

### Risks
- Shared process state is the remaining leak surface, so the cross-org leak suite
  gates multi-org mode.
- Connection budget grows with orgs × instances, so a pooler is a prerequisite.
- Partial migration fan-out, contained by per-org schema gating.
- SSR latency from the extra hop.
- …and 2 more (moving Better Auth across processes; Lambda handler drift).

### Out of scope
- Pooled RLS tenancy, static export, moving existing deployments onto a fleet,
  a control-plane UI, Lambda topology changes.

### Deviations
- ADR-038 Context §3 is superseded by ADR-080.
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
client, plus a same-origin rewrite. The gate runs in single-org mode: the org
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
  allowlist (sign-in, branding logo, signed inbound webhooks). A test fails if
  any route is mounted outside the gate.
- The scheduler calls the tick use case in-process, and the
  `/api/internal/scheduler/tick` route is deleted.
- Denials write audit events (ADR-033) with reason, host, workload and actor.

### 3.4 `apps/web`
- Server-side tRPC caller → HTTP client that forwards cookies and mints an
  assertion per request. The ADR-012 prefetch and hydration shape is unchanged.
- `next.config.ts` rewrite: `/api/:path*` → `${API_INTERNAL_URL}/api/:path*`.
- Remove `@wayfinder/application` and `@wayfinder/adapters` from dependencies
  and `transpilePackages`, along with now-unused `serverExternalPackages`.
- Type-only import of the API's `AppRouter`.
- A test asserts web's dependency list and that no web source reads
  `DATABASE_URL`, `MINIO_*`, `BETTER_AUTH_SECRET` or AI provider env.

### 3.5 Packaging and deployment
- `Dockerfile`: new `runtime-web` target (no LibreOffice, JRE, DSS or onnx),
  published as `:<version>-web` by `publish.yml`. The default image is unchanged.
- `docker-compose.prod.yml`: `web` gets `API_INTERNAL_URL: http://api:3001`
  and `WORKLOAD_ASSERTION_SECRET`; `api` gets the secret and the auth env;
  `SCHEDULER_TICK_SECRET` and `WEB_BASE_URL` are removed.
- `.env.min.example.prod` and `docs/guides/upgrading.md`: rename the secret,
  with an upgrade note.
- Cloud guides (AWS, Azure, Railway): add `API_INTERNAL_URL`, the API on a
  private network, and optional `:<version>-web`.
- `deploy/lambda`: re-point handlers at the moved container and mint
  assertions. `deploy-lambda` CI stays green.

## 4. Database changes

None.

## 5. Implementation order

1. Spike: prove Next rewrites stream SSE chat without buffering on the installed
   Next version. Stop and re-plan if they don't.
2. Domain entities, ports and `decideTrust`, test first.
3. Assertion signer/verifier and `SingleOrgResolver` adapters, test first.
4. Move the container and routers to `apps/api`, then mount tRPC and Better Auth.
5. Move the route handlers, then add the gate and the mounted-outside-gate test.
6. Switch web to the HTTP client and rewrite, and strip its dependencies.
7. Move the scheduler tick in-process and retire `SCHEDULER_TICK_SECRET`.
8. Dockerfile target, compose, env examples, guides, Lambda.
9. Full e2e run against the compose topology, then `./validate.sh`.

## 6. Risks / open questions

- SSE buffering through the rewrite (step 1 gates the phase).
- Better Auth cookie names, callbacks and `BETTER_AUTH_URL` must be unchanged,
  or existing sessions are lost on upgrade.
- An SSR page that issues many tRPC calls pays the hop on each one. Batch through
  the tRPC HTTP batch link.
- Clock skew beyond 60 s denies requests. The guides call for NTP.

## 7. Acceptance criteria

- [ ] SSE chat streams through the rewrite (spike result recorded in the
      implementation summary).
- [ ] `apps/web` has no `@wayfinder/application` or `@wayfinder/adapters`
      dependency and reads no backend secret (test).
- [ ] No API route is reachable outside `RequestTrustGate` (test).
- [ ] A request without a valid assertion is denied and audited, including one
      sent directly to the API port.
- [ ] A request with a valid assertion but no session is denied on every
      non-public route.
- [ ] Assertions older than 60 s, for another audience or for another host, are
      denied (unit tests on `decideTrust`).
- [ ] Rotation: requests signed with the previous secret are accepted while it
      is configured.
- [ ] Every existing unit, component and e2e test passes. Existing sessions
      survive an upgrade from 0.64.0.
- [ ] The `runtime-web` image contains no LibreOffice, JRE or onnxruntime.
- [ ] `VERSION` and root `package.json` read `0.65.0`.
