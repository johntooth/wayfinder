# Phase — Split Deployment, Part 2: Org-Routed Backend, One Database per Org

- **Status**: Awaiting review (`/doc-review`); depends on
  `split-backend-extraction.phase.md` being implemented
- **Target version**: **MINOR**, 0.65.0 → 0.66.0 (new control-plane schema, new
  feature)
- **PRD**: `docs/development/prd/split-deployment-and-shared-org-backend.prd.md`
- **ADRs**: ADR-080 (org-routed backend), ADR-081 §2.2 and §3 (org binding,
  least privilege)
- **Depends on**: ADR-079 implemented (0.65.0); a connection pooler for
  multi-org mode (`scaling-new-infrastructure.phase.md`, pooler item)

The approved change summary is in `split-backend-extraction.phase.md`.

---

## 1. Goal

One API fleet serves many orgs. Each request is bound by host to that org's
database, bucket, AI and tracing credentials, and cache keyspace, so data and AI
context cannot cross orgs. With no control-plane database, behaviour is
unchanged.

## 2. Approach

Swap `SingleOrgResolver` for a registry-backed resolver when
`CONTROL_PLANE_DATABASE_URL` is set. Turn the process-wide container into
per-org container scopes. Close every shared-process leak path in ADR-080 §3,
and prove it with a cross-org leak suite before multi-org mode can start.

## 3. What is built

### 3.1 Domain (`packages/domain`)
- Port `ISecretResolver` (Result pattern).
- Pure rule: `OrgBinding.status` → serve / suspended / schema-behind outcome.

### 3.2 Adapters (`packages/adapters`)
- Control-plane Drizzle schema and its own migrations folder:
  `admin_org_deployments` (`id`, `created_at`, `updated_at`, `slug` unique,
  `status`, `database_secret_ref`, `storage_bucket`, `storage_secret_ref`) and
  `admin_org_hosts` (`id`, `created_at`, `updated_at`, `host` unique,
  `org_deployment_id`).
- `RegistryOrgResolver` (read-only control-plane credential, short TTL cache
  keyed by host).
- `EnvFileSecretResolver`.
- Org-keyed cache factory. Every existing in-process cache (auth cache,
  `cached-admin-settings`, `cached-permission-resolver`, `ttl-cache` users,
  runtime config) is created through it.
- `PostgresSessionEventBus`: one listener per org database.
- AI provider and Langfuse factories: in multi-org mode, credentials come only
  from org config (ADR-041). The env fallback is disabled.

### 3.3 `apps/api`
- `createOrgContainer(binding)`, cached with bounded LRU and per-org
  `ORG_POOL_MAX`. Request handlers get the scope from the gate, never from a
  module import.
- The gate's org check is now real: host → binding, assertion host must match,
  and the session is validated only in that org's database.
- Scheduler and workers: iterate active orgs, run each job in its org scope, and
  elect a leader by advisory lock in the org database.
- Schema gate: an org whose applied migrations are behind returns 503 for that
  org only.
- CLI: `migrate --all-orgs` (per-org result, non-zero exit if any fail),
  `org add | list | suspend`.

### 3.4 `apps/web`
- Neutral unknown-host page, shown when the API returns the unknown-host reason.
- No other change. Branding already comes from the API per org.

### 3.5 Lint and tests
- An ESLint rule in `apps/api` and `packages/adapters` flags module-level
  mutable `Map`/`Set`/object caches outside the org-keyed cache factory.
- **Cross-org leak suite** (adapter-level integration, two org databases and
  two buckets, one process). It drives chat with RAG, document generation,
  extraction, a scheduler tick and an event-bus notification for org A, then
  asserts org B observes no row, object, trace, cache entry, event, KB chunk or
  LangGraph checkpoint from it. It also asserts that a session cookie minted for
  org A is denied on org B's host.

### 3.6 Deployment docs
- New guide section "Running several orgs on one fleet": control-plane database,
  provisioning an org (database, bucket, secret refs, `org add`), pooler
  requirement, `migrate --all-orgs` in the release step.
- `docs/guides/upgrading.md`: single-org installs need no action.

## 4. Database changes

| Table | Change | Prefix valid? |
| ----- | ------ | ------------- |
| `admin_org_deployments` (control-plane DB) | NEW | yes (`admin_`) |
| `admin_org_hosts` (control-plane DB) | NEW | yes (`admin_`) |
| Org databases | None | n/a |

Generated migrations only. The unique indexes are created on new, empty tables.
If `migration-safety.test.ts` flags them, declare
`-- data-impact: preserved — new table, no existing rows`.

## 5. Implementation order

1. Write the cross-org leak suite first (it fails today) and the cache lint rule.
2. Control-plane schema, migrations, `RegistryOrgResolver`, `EnvFileSecretResolver`.
3. Org-keyed cache factory; migrate every existing cache onto it.
4. `createOrgContainer` and the per-request scope from the gate.
5. Event bus, storage, AI/Langfuse credential rules.
6. Scheduler and worker fan-out, schema gate, CLI commands.
7. Unknown-host page, guides, then `./validate.sh`.

## 6. Risks / open questions

- A cache or singleton missed in step 3 is a leak. The lint rule and leak suite
  are the gates, and both run in CI on every pull request.
- Pool exhaustion as orgs grow. Pooler required; `ORG_POOL_MAX` defaults low.
- LRU eviction of an org scope mid-request must not close a pool in use.
  Reference-count scopes.
- The embedding model is shared across orgs (weights only, no org data).
  Confirm the adapter keeps no per-input cache.

## 7. Acceptance criteria

- [ ] With no `CONTROL_PLANE_DATABASE_URL`, every existing test passes
      unchanged.
- [ ] The cross-org leak suite passes for every asserted path.
- [ ] Lint fails on a new module-level mutable cache outside the factory.
- [ ] Unknown and suspended hosts are denied before any org container is built,
      and are audited in the control-plane log.
- [ ] A session from org A is denied on org B's host.
- [ ] In multi-org mode, an org with no AI credentials in its config fails
      closed. It never uses env credentials.
- [ ] `migrate --all-orgs` reports per org. A behind org returns 503 while
      others serve.
- [ ] Each org's branding renders on its own host.
- [ ] `VERSION` and root `package.json` read `0.66.0`.
