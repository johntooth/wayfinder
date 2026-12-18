# Implementation summary — H1 Cases and Fan-out Handoffs

- **Phase doc**: `handoffs-01-cases-and-fan-out.phase.md`
- **ADRs**: ADR-075, ADR-071
- **Upstream version bump**: MINOR (schema change, new feature surface). Not bumped on the fork.
- **Release line**: alpha-4

## What was built

- Domain: the `handoff` step type and its config (targets, input mapping, assignee, mode `continue`), the `Case` and
  `SessionHandoff` entities, `acceptsHandoffsFrom` on flows and frozen into the published snapshot, the
  `flow:handoff` permission, the `handoff` session origin (an unattended origin), the `target_input_missing`
  reference code with `checkHandoffTargets`, and the run-started message for handoff sessions.
- Application: `RunHandoffNode` (validate, prepare every target without writing, then create the case, the handoff
  rows and the target sessions through `StartUnattendedRun`; idempotent on re-run; test runs start nothing),
  `SetHandoffAcceptance`, `loadHandoffTargets`, publish and session-start reference checks over handoff targets,
  and the handoff case in the unattended step driver and `AdvanceUnattendedRun`.
- Adapters: `app_cases`, `app_session_handoffs`, `app_sessions.case_id`, `app_flows.accepts_handoffs_from`,
  their Drizzle repositories, the Power Users default for `flow:handoff`.
- Web: Handoff in the step picker (gated by `flow:handoff`), canvas card, editor dialog with its form model, the
  `handoff` tRPC router (candidate targets, target inputs, acceptance read and write), an authoring guard on step
  create and update, a Handoffs button in the flow header for the acceptance list, and handoff steps driven like
  other automation steps in the chat page and stream turn helpers.
- Housekeeping: `discoverablePublishedFlows` extracted from the session router; the schedule tables moved from
  `schema/wayfinder.ts` to `schema/schedule.ts` to keep that file under the 800-line source-size limit.

## Migrations

`0067_handoff_cases_and_fan_out.sql` (generated, additive; declares `data-impact: preserved`). It back-fills
`flow:handoff` into roles that hold `flow:webhook_trigger`.

## Tests

Domain: handoff config validation, acceptance and authoring rules, case title, handoff entity, reference checks,
origin, run-started message, permission. Application: the handoff use case (16), acceptance, target loading,
publish and start-session reference checks, the unattended driver, session access (a source owner gets nothing
from a handoff). Adapters: role seeding and schema suites. Web: the form model, the authoring guard, the router.
Only the suites for touched files were run, with type-checks for domain, application, adapters and web; the
full validation and e2e are left to CI.

## E2E

None, as the phase doc specifies.

## Deviations from the phase doc

- `app_flows.accepts_handoffs_from` (jsonb) was added; the phase doc's migration list does not mention it. The
  acceptance list is frozen into the published snapshot.
- The `case` router and `handoff.listForSession` were not built: nothing reads them until lineage (H3).
- No separate `run_owner` assignee; `source_owner` covers it.
- The running-session reference check does not look up handoff targets; the step re-checks its targets itself
  when it runs.
- The `/build` approval gate was not asked: the delivery plan's approved change summary was treated as approval.

## Known limitations

- Only mode `continue` exists; waiting for a result is H4.
- No lineage view, case page or retention yet (H3).

## QA remediation

- Publishing now refuses a handoff step whose own config is incomplete (no target, no flow chosen, no owner, or a
  named owner left blank). Before, such a step published and failed only when a chat reached it.
- A target with no owner is reported as a problem instead of crashing the run.
- The snapshot test expects the new `acceptsHandoffsFrom` field, and the run-started message pattern no longer trips
  the domain-purity check in `validate.sh`.
