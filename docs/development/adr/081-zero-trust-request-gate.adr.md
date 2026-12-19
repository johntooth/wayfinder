# ADR-081 — A Zero-Trust Request Gate at the API Boundary

- **Status**: Proposed (scoped by `split-deployment-and-shared-org-backend.prd.md`)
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
`removed-routes.test.ts`). The allow/deny logic is a pure domain function
returning a `TrustDecision`, unit-tested without HTTP.

### 2. Three checks, all required

1. **Workload.** The caller proves it is a Wayfinder workload with a short-lived
   assertion (HMAC-SHA256, ≤ 60 s, audience `api`, bound to the request host),
   verified by `IWorkloadAssertionVerifier`. The web tier adds it to every
   proxied and SSR request. Workers and Lambda handlers mint their own. An
   assertion alone grants **no data access**.
2. **Org.** `IOrgResolver` resolves the host to an `OrgBinding` (ADR-080). The
   assertion's host claim must match. Unknown, suspended or mismatched → deny.
3. **User.** The Better Auth session is validated **only in the resolved org's
   database**, so a session from org A cannot validate for org B. Public
   endpoints (sign-in, branding logo, inbound webhooks with their own signature)
   are an explicit allowlist that still requires checks 1 and 2.

### 3. Least privilege behind the gate

- Each org's database role and bucket credential reach only that org's
  resources (ADR-080 §3).
- The API's control-plane credential is read-only.
- The web tier holds only the assertion secret and `API_INTERNAL_URL`.

### 4. Every denial is audited

A denial writes an audit event (ADR-033) to the resolved org's log, or to the
control-plane log when no org resolved. It records the reason code, host,
workload and actor (ADR-060). Denials are never silently dropped.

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
  the 60 s window denies requests, so hosts need NTP.
- One more secret to manage, offset by retiring `SCHEDULER_TICK_SECRET`.
