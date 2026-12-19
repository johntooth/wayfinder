# ADR-080 — Org-Routed Shared Backend, One Database per Org

- **Status**: Proposed (scoped by `split-deployment-and-shared-org-backend.prd.md`)
- **Date**: 2026-12-19
- **Supersedes**: ADR-038 Context item 3 only ("isolation is a deployment
  concern"). ADR-038's organisation-as-sharing-scope model is unchanged and still
  applies *inside* each org's database.
- **Builds on**: ADR-079 (backend in `apps/api`), ADR-041 (DB-first config),
  ADR-007 (session-scoped LangGraph), ADR-033 (audit log), ADR-047 (migrations
  as a command), ADR-061 (branding)
- **Relates to**: ADR-037 (superseded pooled RLS, still not revived), ADR-081

## Context

Under ADR-038, an operator who needs isolated data runs a separate deployment.
Isolation is strong, but every org costs its own fleet. The concern for shared
infrastructure is **AI context leakage and data spills**: prompts, retrieved RAG
chunks, LangGraph state, traces, cached settings and documents crossing between
orgs.

ADR-037's pooled schema with RLS shares compute *and* data. Its failure mode is a
single missed filter, and it touches every table. A database per org on shared
compute keeps the isolation boundary where it is today (the database) and moves
only the compute.

## Decision

### 1. The org is resolved from the host, before any adapter exists

`IOrgResolver` maps the request host to an `OrgBinding` using the control-plane
registry (`admin_org_deployments`, `admin_org_hosts`). An unknown or suspended
host fails in the gate (ADR-081) before a container is built.

Behind the web proxy, the API's own `Host` header is `API_INTERNAL_URL`'s host,
and `X-Forwarded-Host` is a header any client can set. So the host is taken
only from a value that is bound to something the caller cannot forge:

- **Proxied and SSR requests**: the host claim inside the signed workload
  assertion (ADR-081 §2.1). The web tier sets it from the host the browser
  reached. `Host` and `X-Forwarded-Host` are ignored.
- **Signed inbound webhooks** (ADR-081 §2.4): the `Host` header of the direct
  request, accepted only because the webhook signature is then verified with
  the resolved org's own secret. A forged host fails the signature.

The org is never taken from a client-supplied id, unsigned header or body.

### 2. One container scope per org

`createOrgContainer(binding)` builds the adapter graph against that org's
database, bucket and secrets. Scopes are cached per org, with bounded LRU
eviction and per-org pool sizing (`ORG_POOL_MAX`). A request handler can only
reach the scope bound to it. No adapter holds a connection to more than one org.

### 3. Every leak path is bound to the org

| Path | Rule |
|---|---|
| Repositories, LangGraph checkpoints, KB chunks / embeddings, audit log | Live in the org's database, so they are isolated by construction |
| Event bus (Postgres LISTEN/NOTIFY) | One listener per org database |
| Object storage | One bucket per org, with credentials scoped to that bucket |
| AI provider and Langfuse credentials | From the org's DB-first config (ADR-041). The env fallback is disabled in multi-org mode |
| In-process caches (auth, runtime config, permissions, TTL caches) | Created only through an org-keyed cache factory. A lint rule flags module-level mutable caches elsewhere |
| Scheduler and workers | Iterate active orgs. Each job runs in that org's scope, with leader election by advisory lock in the org database |
| Embedding model weights | Shared. They hold no org data |

### 4. Registry, secrets and migrations

- The registry lives in an optional control-plane database
  (`CONTROL_PLANE_DATABASE_URL`) with its own migrations folder. The API's
  credential for it is read-only on the registry tables.
- The control-plane database also holds `admin_platform_audit_events`, the
  platform's own audit log (§7). The API writes it through a second, insert-only
  role (`CONTROL_PLANE_AUDIT_DATABASE_URL`) that has `INSERT` on that table and
  nothing else.
- Database and storage credentials are *references* resolved by
  `ISecretResolver`. This change ships an env/file adapter.
- `migrate --all-orgs` applies migrations to each org under its existing
  advisory lock and reports per org. An org whose schema is behind gets 503;
  other orgs are unaffected.
- `org add | list | suspend` CLI commands manage the registry.

### 5. Single-org mode is today

With no `CONTROL_PLANE_DATABASE_URL`, the resolver returns one binding built
from `DATABASE_URL` and the existing env, for every host. Behaviour is identical
to 0.64.0.

### 6. Branding follows the org

Branding is already DB-first, so it is now naturally per org. ADR-061's "one
brand per install" becomes one brand per org without code change.

### 7. Org and platform administration are separate

There are two administrative scopes, and neither reaches into the other.

| | Org scope | Platform scope |
|---|---|---|
| Who | Org admins (existing admin roles, ADR-038 §5) | Platform operator |
| Data | The org's own database and bucket | The control-plane database only |
| Audit log | The org's `core_audit_log` (ADR-033) | `admin_platform_audit_events` |
| Records | Everything that happens inside the org, including gate denials for a request that resolved to the org | Gate denials where no org resolved (unknown or suspended host), and registry changes (`org add`, `org suspend`) |
| Tooling | The admin UI | The `org` and `migrate` CLI commands, run with the operator's own credential |

- An org admin never sees the platform log, and nothing about other orgs.
- The platform operator manages the registry and reads the platform log. The
  control plane gives no read path into any org's database or audit log.
- The API process holds no write credential on the registry. Registry writes
  come only from the CLI.

## Alternatives considered

- **Pooled schema with RLS (ADR-037).** One missed filter is a leak, and it
  needs a schema change on every table. Rejected given the leak concern.
- **Schema per org in one database.** Weaker isolation than a database per org,
  with the same migration fan-out. Rejected.
- **Keep instance per org.** No leak risk from shared compute, but the
  operating cost is what this change exists to remove. Remains available as the
  strongest option.

## Consequences

**Positive**

- Data and AI context are isolated at the database and bucket, as today.
- Adding an org is a registry entry plus provisioned resources, with no redeploy.

**Negative**

- Shared process memory is the remaining leak surface. The cross-org leak suite
  and the cache-factory lint rule are mandatory gates.
- Connection count grows with orgs × instances. Multi-org mode requires a pooler.
- Migration fan-out can partially fail. Per-org schema gating contains it.
