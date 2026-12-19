# PRD — Split Deployment and a Shared, Org-Isolated Backend

- **Status**: Draft
- **Date**: 2026-12-19
- **Author**: johntooth
- **Target version**: staged — 0.65.0 (backend extraction, MINOR) then 0.66.0
  (org-routed backend, MINOR). See the two phase docs.

## 1. Problem

Today an operator who needs to keep one organisation's data apart from another's
must run a separate Wayfinder deployment per organisation (ADR-038 §3). Every new
org means another web process, API process, image rollout and set of
infrastructure, which makes running many orgs expensive. The frontend can't be
scaled, released or placed on the network separately either: `apps/web` is both
the UI and most of the backend (tRPC, Better Auth, chat streaming, documents and
32 route handlers), so it holds the database credentials, every integration
secret and the full adapter graph.

The biggest worry in sharing infrastructure between orgs is **AI context
leakage and data spills**: one org's prompts, retrieved knowledge-base content,
traces, cached settings or documents reaching another org.

## 2. Users / Personas

- **Platform operator**: runs Wayfinder for several organisations and wants to
  add an org without standing up a new instance.
- **Organisation admin / data owner**: needs assurance that their sessions, RAG
  content, AI provider context and audit trail never reach another org.
- **Ops / infrastructure owner**: wants a thin frontend that scales, releases and
  sits on the network separately from the backend.
- **Single-org self-hoster**: wants today's one-image install to keep working
  unchanged.

## 3. Goals

- `apps/web` holds no database connection, adapter or integration secret. It
  renders UI and talks to `apps/api` over HTTP only.
- `apps/api` hosts all backend surfaces: tRPC, Better Auth, chat streaming,
  documents, signing, triggers, webhooks, scheduler and workers.
- One API fleet serves many orgs. Each org has its own database, object-storage
  bucket, AI and tracing credentials, and cache keyspace, picked per request
  from the request host.
- Every API request passes one zero-trust gate. Being on the network grants
  nothing: each request proves who the workload is, who the user is, and which
  org it is for.
- A cross-org leak test suite must pass before multi-org mode can be enabled.
- With no org registry configured, behaviour is identical to today (single-org
  mode).

## 4. Non-goals

- Pooled single-database tenancy with RLS (ADR-037 stays superseded).
- A static-export frontend. `apps/web` stays Next.js with SSR.
- Moving existing per-org deployments onto a shared fleet (a data migration).
- A control-plane UI. Orgs are provisioned with a CLI command.
- Changing the Lambda topology (ADR-056) beyond keeping it working.
- Per-org custom code or per-org image versions.

## 5. Key entities

| Entity | Lives in | New / existing | Notes |
| ------ | -------- | -------------- | ----- |
| `OrgBinding` | `packages/domain/src/entities/org-binding.ts` | new | Resolved org for a request: org id, slug, database/storage/secret references, status |
| `WorkloadAssertion` | `packages/domain/src/entities/workload-assertion.ts` | new | Verified claims of a short-lived service assertion (issuer workload, audience, org host, expiry) |
| `TrustDecision` | `packages/domain/src/entities/trust-decision.ts` | new | Pure allow/deny outcome of the gate with a reason code, used for audit |
| `IOrgResolver` | `packages/domain/src/ports/` | new | host → `OrgBinding` (Result) |
| `IWorkloadAssertionVerifier` | `packages/domain/src/ports/` | new | header → `WorkloadAssertion` (Result) |
| `ISecretResolver` | `packages/domain/src/ports/` | new | secret reference → value (Result) |
| Organisation (sharing scope) | ADR-038 | existing | Unchanged. Still a sharing scope *inside* one org's database |

## 6. User stories

1. As a platform operator, I can run `org add` to register a new org with its
   hosts, database and bucket, and the existing fleet starts serving it without
   a redeploy.
2. As an org admin, I can sign in at my org's host and see only my org's
   branding, flows, sessions and documents.
3. As a data owner, I can rely on the fact that a request for my org can only
   reach my org's database, bucket, AI credentials and traces.
4. As an ops owner, I can deploy and scale the `web` image separately from the
   `api` image, and keep the API off the public network.
5. As a self-hoster, I can upgrade with `docker-compose.prod.yml` and keep one
   org, one database and today's behaviour.

## 7. Pages / surfaces affected

- All `apps/web/src/app/api/**` route handlers move to `apps/api`. The browser
  reaches them through a same-origin proxy in Next.js middleware, so URLs are
  unchanged.
- `apps/web/src/server/**` (tRPC routers, context, gates) move to `apps/api`.
- `apps/web/src/lib/container*.ts` move to `apps/api`. Web keeps only a typed
  tRPC HTTP client.
- `/api/internal/scheduler/tick` is removed: the scheduler calls its use case
  in-process in `apps/api`.
- `GET /health` becomes liveness only (`{ ok: true }`). The current health
  payload moves behind the gate to `GET /health/details`.
- New neutral page for an unknown or unprovisioned host.
- `apps/api` CLI: `migrate --all-orgs`, `org add | list | suspend`.

## 8. Database changes

| Table | Change | Prefix valid? |
| ----- | ------ | ------------- |
| Org databases | None. Each org database keeps today's schema | n/a |
| `admin_org_deployments` (control-plane DB) | NEW: slug, status, database/storage/secret references | yes (`admin_`) |
| `admin_org_hosts` (control-plane DB) | NEW: host (unique) → org deployment | yes (`admin_`) |
| `admin_platform_audit_events` (control-plane DB) | NEW: platform audit log (gate denials with no resolved org, registry changes). Insert-only for the API | yes (`admin_`) |

The control-plane database is optional and exists only in multi-org mode. Its
migrations are additive new tables in their own migrations folder, covered by
`migration-safety.test.ts`.

Org data and platform data stay apart (ADR-080 §7): org admins see their own
org's `core_audit_log` only, and the platform operator sees the control-plane
database only.

## 9. Architectural decisions

- **ADR-079**: `apps/web` is UI-only and the backend lives in `apps/api` (new).
- **ADR-080**: org-routed shared backend with a database per org. Supersedes
  ADR-038 Context item 3 (new).
- **ADR-081**: zero-trust request gate at the API boundary (new).
- Assumes `001-hexagonal-architecture`, `007-session-scoped-langgraph`,
  `012-trpc-ssr-prefetching`, `033-immutable-audit-log-and-legal-hold`,
  `038-organisations-as-sharing-scope`, `041-first-run-onboarding-and-db-first-config`,
  `046-container-image-distribution`, `047-migrations-as-explicit-command`,
  `056-lambda-as-a-second-deployment-topology`,
  `060-request-scoped-audit-actor-context`,
  `061-install-wide-branding-and-theme-tokens`. File names are given because
  ADR numbers 033, 038, 056 and 060 are each used by two ADRs.

## 10. Acceptance criteria

- [ ] `apps/web` has no dependency on `@wayfinder/adapters` or
      `@wayfinder/application`, and reads no `DATABASE_URL`, `MINIO_*`, AI or
      auth secret. Enforced by a test.
- [ ] Every existing e2e and component test passes against the split topology.
- [ ] The API rejects any request without a valid workload assertion, even from
      inside the network.
- [ ] The API rejects a request whose user session, assertion org or host
      disagree on the org, and writes an audit event for it: to the org's
      `core_audit_log` when an org resolved, otherwise to
      `admin_platform_audit_events`.
- [ ] An org admin cannot read `admin_platform_audit_events` or any other org's
      data, and the API cannot write the registry tables (test).
- [ ] A signed inbound webhook is accepted only with the resolved org's own
      secret; `GET /health` is the only route outside the gate and returns no
      org data.
- [ ] With no control-plane database configured, the API serves `DATABASE_URL`
      and behaves exactly as 0.64.0.
- [ ] The cross-org leak suite (two orgs, one process) passes: no row, object,
      trace, cache entry, event or RAG chunk from org A is observable from org B.
- [ ] `migrate --all-orgs` reports a result per org, and the API returns 503 for
      an org whose schema is behind without affecting other orgs.
- [ ] The `web` image target contains no LibreOffice, JRE or onnxruntime.

## 11. Out of scope / future work

- Cloud secret-store adapters (AWS Secrets Manager, Azure Key Vault) for
  `ISecretResolver`. This change ships only the env/file adapter.
- Per-org egress allowlists for AI providers (a network-policy concern).
- A control-plane admin UI and self-serve org sign-up.
- Moving existing separate deployments into a shared fleet.

## 12. Risks / open questions

- The web middleware proxy (`NextResponse.rewrite` with request headers) must
  stream SSE chat without buffering. Verify against the installed Next version
  during build.
- Behind the proxy the API's `Host` is internal, so the org comes from the
  assertion's signed host claim, never from `Host` or `X-Forwarded-Host`
  (ADR-080 §1).
- One connection pool per org per API instance. A pooler is a prerequisite for
  multi-org mode.
- SSR pages gain a network hop (ADR-012 prefetching).
- Better Auth moving into Express must keep cookie names, callback URLs and
  `BETTER_AUTH_URL` semantics unchanged.
- The Lambda handlers (ADR-056) wire against `container.ts`, which moves.
- Web's type-only `AppRouter` import goes through a devDependency on
  `@wayfinder/api`. The dependency test must allow it as type-only, or
  type-checking web fails (ADR-079 §2).
