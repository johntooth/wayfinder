# Bug fix — analyse and approval governance QA findings

Found while QA-ing the Analyse delivery stack (A1–A8) before merge. No GitHub issue.
Severity: minor. Base: `main` (unreleased work only).

## Approved change summary

The evidence re-check now reads the subject step from the version the session
runs on, as the separation and sign-in rules do. A malformed step id on the
analyse endpoints returns "not found" instead of a server error. The three
dependency overrides move to their patched versions so `pnpm audit` passes.

- **Evidence re-check, as intended:** runs when the subject is an analyse step in
  the session's pinned version. **Today:** runs only if the live draft still has
  that step as an analyse step, so a draft that deletes or retypes it silently
  skips the re-check.
- **Analyse step id, as intended:** an id that is not a step id means the analysis
  is not found (404). **Today:** the database rejects the id and the user gets a 500.
- Every re-check, preview or decision, keeps writing its audit entry (unchanged).
- Out of scope: caching the re-check, upgrading `@changesets/cli` or
  `typescript-eslint` themselves.

## 1. Evidence re-check reads the live draft

**Root cause (verified).** `DecisionGovernance.recheckEvidence` calls
`flowNodes.findById(subjectNodeId)` and checks `type === "analyse"` against the
live `app_flow_nodes` row. A session is pinned to a published version (ADR-015),
so the live row can be retyped, edited or deleted in an unpublished draft. When it
is, the re-check returns null and the approver is told nothing.

**Reproduction.** Pin a session to a version whose subject step is an analyse
step; delete that step from the draft without publishing; open the decision
modal. No evidence check runs.

**Fix plan.** Resolve the session's graph with `resolveSessionGraph` (as the
separation and sign-in checks already do) and look the subject step up there.

## 2. Malformed analyse step id returns 500

**Root cause (verified).** `app_extraction_runs.node_id` is `uuid`. The analyse
router accepts any non-empty `nodeId`, and the evidence-table route accepts any
path segment. `findSessionRun` sends it to Postgres, which raises
`invalid input syntax for type uuid`; the repository maps that to
`INFRA_FAILURE`, which the router and route return as 500.

**Reproduction.** `GET /api/sessions/<session>/analyse/not-a-uuid/evidence-table`
as the session owner returns 500.

**Fix plan.** Validate the id at the edge: the router's `nodeId` becomes
`z.string().guid()` (a 400 from input validation), and the route returns 404
for an id that is not a UUID before reading anything.

## 3. `pnpm audit` high and critical advisories

**Root cause (verified).** Transitive dependencies resolve below patched versions:
`cross-spawn` 7.0.x (via `@changesets/cli` → `spawndamnit`), `minimatch` 11.0.x ≤ 11.0.6
(via `typescript-eslint`), and `vite` 6.4.5 (in `apps/api`; the existing override
floor is `^6.4.4`).

**Fix plan.** Raise the root `pnpm.overrides`: `cross-spawn` ≥ 7.1.1, `minimatch`
11 ≥ 11.0.7, `vite` ^6.4.6. Reinstall, re-run the suites and `validate.sh`.

## Deviation: e2e analyse seed returned 500

Found during verification, outside the approved plan. `seedAnalyseSession` set the
flow's status to published but recorded no flow version, so the session was unpinned
and the analyse run refused to start. The seed now publishes a version.
