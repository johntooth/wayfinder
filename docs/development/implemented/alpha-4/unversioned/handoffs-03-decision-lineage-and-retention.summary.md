# Implementation summary — H3 Decision Lineage, Retention and the Case Audit Page

- **Phase doc**: `handoffs-03-decision-lineage-and-retention.phase.md`
- **ADRs**: ADR-077 §1, §5, §6
- **Upstream version bump**: MINOR (new feature; no schema change). Not bumped on the fork.
- **Release line**: alpha-4

## What was built

- Domain: `buildDecisionLineage` (pure) in `decision-lineage.ts`, with `contributingSessionIds` (walks handoffs
  upstream from the deciding session, skipping failed and superseded handoffs and loops, and leaving out siblings that
  share only a case) and `lineageSessionIdsOf`. The port `IDecisionLineageRepository` for the retention sweep.
- Application: `LoadDecisionLineage` gathers the sessions, approvals, handoffs, uploads, generated documents, analyse
  runs (with their model stamp) and knowledge for a decision. `DecideApproval` takes it as an optional dependency and
  writes `record_snapshot.lineage` only when at least one handoff fed the session; a lineage that cannot be read
  refuses the decision, leaving it pending. `ApplyRetentionPolicies` excludes every session named by a decided
  lineage, alongside held sessions; if the list cannot be read the sweep aborts, as it does for legal holds.
- Adapters: `DrizzleDecisionLineageRepository`, one read over `app_session_approvals.record_snapshot`.
- Web: `case.get`, `case.lineage` and `handoff.listForSession`; `buildLineageView`, which decides full or
  outcome-and-hashes per session; the Decision lineage page at `/approvals/[approvalId]/lineage`, linked from the
  decision page when the record carries a lineage.

## Files

- **Created**: domain `decision-lineage.ts` (+ test); application `load-decision-lineage.ts` (+ test),
  `decide-approval-lineage.test.ts`; adapters `drizzle-decision-lineage-repository.ts` (+ test); web
  `routers/case.ts` (+ test), `session-openable.ts`, `lib/decision-lineage-view.ts` (+ test), the lineage page.
- **Modified**: `decide-approval.ts`, `apply-retention-policies.ts` (+ test), `handoff.ts` router, `router.ts`,
  the approval detail page, `container-approval-use-cases.ts`, `container.ts` (no net lines), `apps/api` container,
  `docs/features.md`.

## Migrations

None. The lineage is jsonb inside the existing `record_snapshot`.

## Tests

Domain: lineage membership, content, `unhashed`, model stamp, immutability of the input, record reading.
Application: the loader (including failure on a failed read), the decision freezing, refusing and omitting the
lineage, and the sweep (lineage plus hold exclusion, no-handoff decisions swept as before, read failure aborts).
Adapters: the generated SQL. Web: the router (full vs summary, no enrolment, oversight, refusal), and the view model.
Suites for domain, application, adapters (db, repositories) and web (server, lib, app) were run, with type-checks.

## Deviations from the phase doc

- The adapter test checks the shape of the generated SQL rather than running against Postgres, which is not available
  in the build environment. The exclusion itself reuses the existing session-scoped delete statements, which are
  covered the same way.
- The phase doc asks for component tests of the page. The repo has no component test harness, so the full-versus-summary
  decision is a pure function (`buildLineageView`) with the tests, and the page only renders its result.
- The sweep guard protects every session in a decided lineage, not only upstream ones, because a lineage is only
  written when a handoff fed the deciding session.
- Lineage is written for every decision (approved, rejected, or changes requested), not only approvals.

## QA remediation

- The retention sweep bound one SQL parameter per excluded session. Lineage makes that list grow without bound, so
  past 65,535 protected sessions Postgres would reject the statement and the whole sweep would stop. The list is now
  bound as a single `text[]` parameter, in both the table deletes and the audit-log function call. Checked live
  with 70,000 excluded ids.
- Found while checking the above, and already broken on `main`: the cutoff was passed as a raw `Date`, which
  Drizzle's postgres-js driver cannot serialise, so every retention delete failed with `ERR_INVALID_ARG_TYPE`. It is
  now passed as ISO text cast to `timestamptz`, as the event-watch and schedule repositories already do.
