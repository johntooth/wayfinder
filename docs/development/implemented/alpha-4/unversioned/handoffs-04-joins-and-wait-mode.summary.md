# Implementation summary — H4 Contribution Slots, Joins and Wait-for-Result

- **Phase doc**: `handoffs-04-joins-and-wait-mode.phase.md`
- **ADRs**: ADR-076 §1–§4, §6; ADR-075
- **Upstream version bump**: MINOR (schema change). Not bumped on the fork.
- **Release line**: alpha-4

## What was built

- Domain: `ContributionSlot` and its helpers in `contribution-slot.ts` (validation, slot statuses derived from handoff
  rows, join state, the `slot_<slot>_<field>` step-output keys, the outcome of a session as a contribution). Flows
  declare `contributionSlots`, copied into each published snapshot. A handoff target gains `mode: "continue" | "wait"`
  and an optional `slot`, validated together. The `contribution` field-value source reads a slot's values, and the
  reference check reports `target_slot_unknown`. `ICaseRepository.withLock` serialises fan-in per case.
- Application: `RunHandoffNode` fills a slot (finding or creating the one endpoint session for the case under the case
  lock, recording the contribution at once with the source's outcome and decider) or parks the step in wait mode.
  `SettleWaitingHandoffs` records a waiting target's outcome on its handoff row and releases the step. `EvaluateJoin`
  holds a handoff-started session on a flow with slots at its first step until every required slot has reported, then
  writes one output carrying each slot's status, decider and values. The unattended driver treats both as "waiting".
  `SetContributionSlots` saves slots; publish refuses a flow whose slots are invalid.
- Adapters: `app_flows.contribution_slots`, the partial unique index on `(case_id, to_flow_id, slot)` (a duplicate maps
  to `CONFLICT`), `DrizzleCaseRepository.withLock`, and the sweeper now resumes `handoff` nodes and manual-origin
  sessions parked at one.
- Web: the handoff step editor's "After it starts" choice, a Contributions dialog in the flow header, a Contribution
  group in the value picker, `handoff.targetSlots`, `contributionSlots`, `setContributionSlots` and `joinStatus`, and a
  banner on a held session listing each slot's state.

## Files

- **Created**: domain `contribution-slot.ts` (+ test); application `evaluate-join.ts`, `settle-waiting-handoffs.ts`,
  `set-contribution-slots.ts` (each with a test); adapters migration `0069_handoff_contribution_slots.sql`,
  `drizzle-case-repository.test.ts`; web `contribution-slots-model.ts` (+ test), `contribution-slots-button.tsx`,
  `awaiting-contributions-model.ts` (+ test), `awaiting-contributions.tsx`.
- **Modified**: the flow, flow-version, flow-node, handoff-node, flow-references and field-value-source entities;
  `RunHandoffNode`, `AdvanceUnattendedRun`, `PublishFlowVersion`, `resolve-field-values`, `schedule-node-event`;
  the flow, handoff-repository and unattended-run repositories and the schema; the web handoff router, the step model
  and modal, the value picker, the flow config header, the chat page (three lines), `docs/features.md`.

## Migrations

`0069_handoff_contribution_slots.sql`: `app_flows.contribution_slots` (jsonb, default empty) and the partial unique
index on `app_session_handoffs`. Declared `-- data-impact: preserved`.

## Tests

Domain, application (automation and flow), adapters (db, repositories) and the whole web `components`, `server`, `lib`
and `app` trees were run, with type-checks for domain, application, adapters, web and the API. Neither
`./validate.sh` nor e2e was run; CI covers them.

## Deviations from the phase doc

- **Concurrency is tested as SQL shape, not against Postgres**, which is not available in the build environment. The
  unique index and the case lock are what guarantee one endpoint session; neither was exercised against a database.
- **The case lock is `FOR NO KEY UPDATE`, not `FOR UPDATE`** as the ADR says. The lock holder's own writes check a
  foreign key onto the case row, which `FOR UPDATE` would make wait on itself.
- **A waiting step's result is picked up by the sweeper**, which polls the target session's status, rather than by a
  hook on every way a session can end. The wake-up latency is the sweep interval.
- **Slot status is exposed to later steps as output fields** (`slot_<slot>_status`, `_decided_by` and one per declared
  field); that output also marks the join as released.
- **The sweeper resumes `handoff` nodes in manual-origin sessions** as well, so a wait started by a person's own run is
  not stranded.
- **A `contribution` source is not checked against the flow's own slots** in the reference check; the picker only
  offers declared ones.
- **Chat is not blocked while a session is held**; the banner informs, and the held step does not begin.
- **Component tests are model tests**, as the repo has no component harness.

## QA remediation

- `validate.sh` failed on this branch: three tests and one use case from H5 had landed here without the H5 wiring
  that makes them pass (`send-changes-to-contribution.ts` and its test, `decide-approval-contribution.test.ts`, and
  the join-deadline test in `scheduled-session-fire-handler.test.ts`). They are removed here and restored in H5,
  where `DecideApproval` and the scheduler handler are wired for them.
