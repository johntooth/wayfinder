# ADR-076 — Contribution Slots and Joins: One Mechanism for Fan-in and Wait-for-Result

- **Status**: Proposed (scoped by `flow-handoffs-and-decision-lineage.prd.md`)
- **Date**: 2026-12-17
- **Builds on**: ADR-075 (cases and handoffs), ADR-044 (change-request routing target),
  ADR-019 / `session-schedule.ts` (scheduler and schedule anchors), branch rules
  (`branch-rule.ts`), ADR-040 (approval subject)

## Context

Two needs look different but are the same mechanism:

- **Fan-in.** An endpoint flow (for example an executive approval) waits for finance, legal
  and HR contributions before it proceeds.
- **Wait-for-result.** Flow A hands off to B1…Bn and waits for their outcomes before it
  decides. A is itself the session that waits.

In both, one session waits for contributions from others. Flow designers must also be able
to say what happens when a contribution never arrives, without a new system replacing the
scheduled, email and branch nodes they already use. A session holds one `current_node_id`,
so a scheduled node cannot run while the session waits at a join.

## Decision

### 1. Receiving flows declare contribution slots

A flow declares `contributionSlots` (versioned with the flow and copied into the snapshot,
like `triggerInputs` in ADR-064 §1). Each slot has a `key`, a label, the source flow(s) it
expects, the fields it carries, and `required: boolean`.

### 2. A join finds or creates the case's session

A handoff with a `slot` joins the case: the use case finds the target flow's session for that
case, or creates it. The find-or-create runs in one transaction that first locks the case row
(`SELECT … FOR UPDATE` on `app_cases`), so two arrivals, for the same slot or different ones,
cannot create two endpoint sessions. A partial unique index on `(case_id, to_flow_id, slot)`
in `app_session_handoffs`, over rows whose `slot` is set and whose `status` is not
`superseded` or `failed`, stops a slot holding two active contributions while keeping the
superseded rows §6 requires. In `wait` mode the joining session is the source itself: its
handoff node declares implicit slots, one per target.

### 3. The session waits in a derived state

The joining session waits at a `join` point (a handoff node in `wait` mode, or the receiving
flow's first node when it declares slots) until every required slot is filled. The state
`awaiting_contributions` is derived from the handoff rows, never stored, in the same way as
ADR-065's derived run status.

### 4. Contributions carry their status and are readable as values

A contribution arrives with the source session's outcome: `approved`, `rejected`, `failed`,
`withdrawn` or (§5) `missing`, and who decided it. `FieldValueSource` gains
`{ kind: "contribution"; slot; fieldKey }`, and `slot.status` / `slot.decidedBy` are
readable by branch rules, the approval subject (ADR-040) and document templates.

### 5. The smallest build for a missing contribution

Two additions; everything else is configured with existing nodes:

1. **An optional deadline on the join**, using the scheduled node's fields (`kind`, `spec`,
   `anchor`, `relativeDirection`) and the existing scheduler (`app_session_schedules`). When
   it fires, the join releases with what has arrived.
2. **A `missing` status** on every required slot still unfilled at release.

Escalation (email node or a handoff to a manager flow), proceeding, reminding (a recurring
scheduled node after release) or cancelling are then branch-rule routes on slot status.

### 6. Changes requested on a contribution

`ChangesRequestedTarget` (ADR-044) gains `{ kind: "contribution"; slot }`. When the
endpoint's approval decides `changes_requested` with that target:

- the contributing session is reopened at its own change-request target;
- ownership returns to that session's assignee;
- on completion it creates a new handoff to the same slot; the earlier handoff row is marked
  `superseded` and kept;
- the endpoint returns to waiting on that slot.

### 7. Audit

`contribution.received`, `join.released` (with filled and missing slots) and
`contribution.change_requested` events go through the audit logger with `case_id`.

## Alternatives considered

- **A join that runs timers itself.** Rejected: duplicates the scheduler and scheduled node.
- **Polling the upstream sessions.** Rejected: the handoff rows already carry the state.

## Consequences

- One mechanism covers fan-in and wait-for-result.
- A partial unique index on `app_session_handoffs`, added in the joins phase after the table
  may hold rows (declared `-- data-impact: preserved`).
- Branch rules gain slot-status conditions.
