# ADR-075 — Cases and Flow Handoffs: the Engine Starts the Next Flow

- **Status**: Proposed (scoped by `flow-handoffs-and-decision-lineage.prd.md`)
- **Date**: 2026-12-17
- **Builds on**: ADR-064 (trigger inputs, `trigger_input` value source, session origin),
  ADR-065 (unattended runs, run-as user, hand-off to people), ADR-018 (approver resolution),
  ADR-036 and `038-organisations-as-sharing-scope.adr.md` (group and organisation scoping), ADR-071 (reference checks)

## Context

Real processes span two or three flows: a triage flow routes to specialist flows, and an
endpoint flow (for example an executive approval) consumes their outcomes. Branching inside
one flow covers some of this, but production automation estates (UiPath, n8n) show that
small flows handing off to each other is the common shape.

Wayfinder can start a flow with validated inputs only from outside, through the webhook
trigger (`StartFlowFromWebhook` → `StartUnattendedRun`). Routing a handoff through that
endpoint, or through n8n, would lose the link between the two sessions: `app_sessions` has
no reference to the session it came from.

The original design proposed a shared `requestRef` typed into approval nodes. A ref fixed in
a node is the same for every session of that version, and a ref sent by the client is
untrusted input.

## Decision

### 1. A case, created by the engine

The first handoff in a chain creates an `app_cases` row (id, root session, title from the
root flow and session, timestamps). Every session started by a handoff inherits the source
session's `case_id` (new nullable column on `app_sessions`). Nobody authors a case id and no
client supplies one.

### 2. A `handoff` node type

`FlowNodeType` gains `"handoff"`. `HandoffNodeConfig` lists one or more targets. Each target
has:

- `flowId` — the target flow;
- `inputMapping` — the target's declared trigger inputs (ADR-064), each bound through the
  usual `FieldValueSource` picker;
- `mode` — `continue` (the source carries on) or `wait` (the source waits for the target's
  result; ADR-076);
- `slot` — optional; the contribution slot on the target this handoff fills (ADR-076);
- `assignee` — how the target session's owner is resolved: the existing approver source
  modes (`first_level_supervisor`, `second_level_supervisor`, `dynamic`, `named_user`,
  `run_owner`) plus `source_owner`;
- `carryDocuments` — `none` (default) | `selected` | `all` (ADR-077 §3);
- optional `perGroupItem` — one handoff per item of a repeating group
  (`032-repeating-structured-groups.adr.md`).

Routing from a triage flow uses existing branch rules: each branch leads to its own handoff
node, or one node fans out to several targets.

### 3. Only the engine creates handoffs, and only to flows that accept them

- When the node runs, the use case re-checks the mapping against the target's current
  published version (ADR-071) and refuses before creating anything. A refusal is recorded
  on the source as `run_error` (ADR-065 §5).
- The target flow declares `acceptsHandoffsFrom`: a list of source flow ids. Absent means it
  accepts none.
- The target session is started through `StartUnattendedRun` with `origin: "handoff"`,
  `trigger_source_id` = the handoff row id, and the validated inputs as `trigger_payload`.
- The run-as user is the resolved assignee, so ownership follows the assignee.

### 4. Handoff rows

New table `app_session_handoffs`: `id`, `case_id`, `from_session_id`, `from_node_id`,
`to_session_id`, `to_flow_id`, `to_flow_version_id`, `slot`, `mode`, `inputs` (jsonb),
`inputs_sha256`, `status` (`created` | `delivered` | `completed` | `failed` | `superseded`),
`result` (jsonb), `result_sha256`, timestamps. It is the source of truth for lineage
(ADR-077). A table rather than a parent column, because fan-in gives a session several
sources.

### 5. Access follows the assignee; nothing is granted by lineage

The target session's owner is the assignee. The source user is **not** added as a
participant: they see the target session only if `ResolveSessionAccess` already allows it
through the target flow's visibility, roles or a participant row. What crosses the
boundary is only the declared handoff payload, visible inside the target session.

### 6. Permissions

- `flow:handoff` — configure handoff targets on a flow the user owns; the author must also
  be able to discover the target flow. Admins may configure any flow.
- `flow:handoff_cross_org` — configure a target, or an acceptance, in another organisation
  (ADR-038). Across organisations both sides must name each other explicitly; the target's
  acceptance list must name the source flow, and the assignee is resolved within the target
  organisation.

Both follow the `flow:webhook_trigger` pattern: registered in `permission.ts`, seeded in
`seed-roles.ts` for fresh installs, back-filled by the migration for upgraded installs.

### 7. Audit

`handoff.created`, `handoff.delivered`, `handoff.completed` and `handoff.failed` events go
through the audit logger with `case_id` and the handoff id in metadata, so they join the
hash chain (`033-immutable-audit-log-and-legal-hold.adr.md`).

## Alternatives considered

- **A shared request ref.** Rejected: static per version, or client-supplied.
- **Handoff via the webhook endpoint or n8n.** Rejected: loses lineage and sends internal
  work over a public, token-authenticated path.
- **A parent-session column.** Rejected: cannot express fan-in.

## Consequences

- `origin` gains `handoff` (a text enum without a CHECK constraint; additive).
- New tables `app_cases`, `app_session_handoffs`; new nullable `app_sessions.case_id`.
- Notifications to the assignee are out of scope; the notification outbox is where they
  attach later.
