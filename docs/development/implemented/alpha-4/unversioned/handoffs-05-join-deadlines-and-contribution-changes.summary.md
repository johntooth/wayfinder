# Implementation summary — H5 Join Deadlines, Missing Contributions and Contribution Change Requests

- **Phase doc**: `handoffs-05-join-deadlines-and-contribution-changes.phase.md`
- **ADRs**: ADR-076 §5–§7, ADR-077 §1
- **Upstream version bump**: MINOR (new feature; no schema change). Not bumped on the fork.
- **Release line**: alpha-4

## What was built

- Domain: a slot may declare `deadline: { spec, anchor }` (a relative duration counted from the session starting or from the
  join first holding it). `slotStatusesOf` takes the slots whose time has run out and reads an unfilled one as `missing`,
  which `joinStateOf` counts as answered. `expiredJoinSlots` reads that from the session's schedule rows;
  `joinDeadlineSchedule` describes the row a slot needs; `unknownContributionTargets` finds approval steps aimed at an
  undeclared slot. `ChangesRequestedTarget` gains `{ kind: "contribution"; slot }`. The decision lineage keeps superseded
  handoffs, each marked `superseded`.
- Application: `EvaluateJoin` creates one schedule row per slot with a deadline the first time it holds a session, counts
  expired slots as missing, cancels the rows still waiting when it releases, and treats a release as stale once a
  contribution was superseded after it, so the session is held again. `SendChangesToContribution`, called from
  `DecisionRouting`, reopens the contributing session, returns the approving session to its first step and supersedes the
  contribution; `DecideApproval` audits `contribution.change_requested`. Publish refuses an invalid deadline and a change
  request aimed at an undeclared slot.
- Web: the scheduler's fire handler recognises a join deadline and wakes the held session's run driver; a deadline editor in
  the Contributions dialog; a "Back to the flow that filled …" choice on the approval step's return target; the held-session
  banner and `handoff.joinStatus` read a timed-out slot as missing; the lineage page marks a replaced handoff.

## Files

- **Created**: application `send-changes-to-contribution.ts` (+ test), `decide-approval-contribution.test.ts`; web
  `scheduled-session-fire-handler.test.ts`.
- **Modified**: domain `contribution-slot.ts`, `approval-record.ts`, `decision-lineage.ts` (+ tests); application
  `evaluate-join.ts`, `decision-routing.ts`, `decide-approval.ts`, `publish-flow-version.ts` (+ tests); web handoff router,
  slots model and dialog, approval config encoding and modal, field-value selector context, lineage page and view,
  `container-automation.ts`, `container-approval-use-cases.ts`, `container.ts` (no net lines), `docs/features.md`.

## Migrations

None. A slot's deadline lives in the existing `contribution_slots` jsonb, and the deadline rows use the existing
`app_session_schedules` table.

## Tests

Domain entities (all), application `use-cases` and `services`, web `server`, `lib`, `app` and `components`, with type-checks
for domain, application, web and the API. Neither `./validate.sh` nor e2e was run; CI covers them.

## Deviations from the phase doc

- **The deadline belongs to a slot, not to the join as a whole.** A flow-level deadline would have needed a new column, and
  the phase has no migration. A join releases when every required slot has either reported or run out of time.
- **Only a relative duration is offered** (minutes to weeks), counted from the session starting or from the join first
  holding it, rather than the scheduled node's full set of kinds and anchors.
- **A contribution is marked superseded when changes are requested**, not when its replacement arrives, so the approving
  session can read the slot as waiting in the meantime. The replacement is a new row beside it, as the phase describes.
- **The approving session returns to its first step** to wait, and the held state ends when the replacement arrives, because
  a join is only ever held at the entry step.
- **The contributing session is reopened at its nearest editable step** before the handoff step, rather than at a target the
  contributing flow configures for this purpose; it is the same rule an approval step uses by default.
- **No notification goes to the reopened session's owner** (a stated non-goal), and the approval modal does not describe the
  target; the choice is made on the approval step.
- **A late contribution after a timed-out release is recorded** and is visible on the slot but does not reopen the join.
- **Component tests are model tests**, as the repo has no component harness.
