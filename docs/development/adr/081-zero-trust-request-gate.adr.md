# ADR-081 — A Zero-Trust Request Gate at the API Boundary

- **Status**: Accepted — gate implemented in 0.65.0; org resolution is single-org until Part 2 (ADR-080)
- **Date**: 2026-12-19
- **Builds on**: ADR-079 (backend in `apps/api`), ADR-080 (org-routed backend),
  ADR-033 (audit log), ADR-060 (request-scoped audit actor)

## Context

Once the backend sits behind the web tier (ADR-079) and serves many orgs
(ADR-080), the natural shortcut is network trust: "it came from the web
container, so it's fine". That is the assumption that turns one compromised
component, a misrouted host or a stray internal call into a cross-org spill.

Zero trust here means **no request is trusted for where it came from. Each one
proves who sent it, who the user is, and which org it is for, at one place.** A
service mesh or identity platform would also do this but is not required. This
ADR keeps the layer discrete: one middleware and three ports, working the same
on every deployment target.

## Decision

### 1. One gate, every route behind it

`RequestTrustGate` is Express middleware in `apps/api`, mounted before every
router. A test fails if any route is mounted outside it (like the existing
`removed-routes.test.ts`). The only route allowed outside it is the liveness
probe (§2.5), named in that test. The allow/deny logic is a pure domain function
returning a `TrustDecision`, unit-tested without HTTP.

### 2. Three checks, all required

1. **Workload.** The caller proves it is a Wayfinder workload with a short-lived
   assertion (HMAC-SHA256, ≤ 60 s, audience `api`, bound to the request host,
   issued no more than 60 s ahead of the API's clock), verified by
   `IWorkloadAssertionVerifier`. The web tier's middleware adds it
   to every proxied request (ADR-079 §3) and its tRPC HTTP client to every SSR
   call. Workers and Lambda handlers mint their own. An assertion alone grants
   **no data access**.
2. **Org.** `IOrgResolver` resolves the host to an `OrgBinding` (ADR-080 §1).
   For an asserted request, the host is the assertion's signed host claim;
   `Host` and `X-Forwarded-Host` are not used. Unknown or suspended → deny.
3. **User.** The Better Auth session is validated **only in the resolved org's
   database**, so a session from org A cannot validate for org B. Public
   endpoints are an explicit allowlist that skips this check only: sign-in and
   auth callbacks, the branding logo, and a flow's inbound trigger (its own
   bearer token, ADR-064 §3). They still require checks 1 and 2; they arrive
   through the web proxy like any other `/api/*` call.

   `/api/trpc/*` is on that allowlist too, because the login, setup and
   registration pages call public tRPC procedures before a session exists. The
   gate does not decide for tRPC: each procedure is built on `publicProcedure`
   or `authenticatedProcedure` and refuses a missing session itself, so the
   user check for tRPC lives in `server/trpc.ts`, not in the gate. (Amended in
   0.65.0, when the first running web-to-API request showed the allowlist as
   first written would have denied the login page.)

Two kinds of caller cannot mint an assertion, and each has one named rule:

4. **Signed inbound webhooks** (today `POST /v1/webhooks/n8n/:sessionId`). The
   sender is a third party that calls the API directly. Its own HMAC signature
   replaces check 1. Check 2 still applies: the org is resolved from the
   request's `Host`, and the signature is verified with **that org's** webhook
   secret (from org config in multi-org mode, `N8N_WEBHOOK_SECRET` in single-org
   mode). A request for org A's host signed with org B's secret is denied. Check
   3 does not apply. The webhook allowlist is a fixed list in code, with a test.
5. **Liveness probe** (`GET /health`). Container and load-balancer probes reach
   it without any credential. It is the only route outside the gate, it returns
   only `{ ok: true }`, and it builds no org container. The current health
   payload (database, AI and job checks) moves behind the gate, per org, to
   `GET /health/details`.

### 3. Least privilege behind the gate

- Each org's database role and bucket credential reach only that org's
  resources (ADR-080 §3).
- The API's control-plane registry credential is read-only. Its audit
  credential can only insert into `admin_platform_audit_events` (ADR-080 §4).
- The web tier holds only the assertion secret and `API_INTERNAL_URL`.

### 4. Every denial is audited

A denial is written to exactly one log, following the org/platform boundary
in ADR-080 §7:

- **An org resolved**: the org's `core_audit_log` (ADR-033), visible to that
  org's admins. This covers a bad or missing assertion, a session from another
  org, and a bad webhook signature on a known host.
- **No org resolved** (unknown or suspended host): `admin_platform_audit_events`
  in the control-plane database, visible to the platform operator only. In
  single-org mode every host resolves, so this case does not arise.

Each event records the reason code, host, workload and actor (ADR-060). Denials
are never silently dropped. If the audit write itself fails, the request is
still denied and the failure is logged.

### 5. Practical defaults

- The assertion secret, `WORKLOAD_ASSERTION_SECRET`, replaces the retired
  `SCHEDULER_TICK_SECRET`, so compose still needs one shared secret.
- `WORKLOAD_ASSERTION_SECRET_PREVIOUS` allows rotation without downtime.
- Platform mTLS or private networking can be layered on and is recommended in
  the cloud guides, but is not required for the gate to hold.

## Alternatives considered

- **Network trust (private subnet only).** One misconfigured ingress or SSRF
  bypasses everything. Rejected as the sole control.
- **Mandatory mTLS / service mesh.** Strong, but differs per platform and
  breaks the one-image compose install. Optional, not required.
- **Asymmetric (Ed25519) assertions.** Only the API verifies, and an API
  compromise is already total, so it adds key-management cost for little gain.
  HMAC was chosen; this can be revisited if third-party callers appear.
- **Per-org egress allowlists for AI providers.** Useful, but a network-policy
  concern outside the application. Out of scope.

## Consequences

**Positive**

- Org binding, user identity and caller identity are enforced in one testable
  place, on every target.
- A reachable API is not an exploitable API: no data access without all three
  checks.

**Negative**

- Every workload (web, workers, Lambda) must mint assertions. Clock skew beyond
  60 s either way denies requests, so hosts need NTP.
- One more secret to manage, offset by retiring `SCHEDULER_TICK_SECRET`.
