# PRD — Flow Handoffs and Decision Lineage

- **Status**: Draft
- **Date**: 2026-12-17
- **Author**: Claude Code, drafted for the repo owner's review
- **Target version**: MINOR per thread, planned 0.49.0 (reference integrity, A1) and 0.57.0–0.63.0 (H1–H7) of `to-be-implemented/_delivery-plan-analyse-then-handoffs.md`

## 1. Problem

Processes rarely live in one flow. A triage flow routes to specialist flows; an endpoint
flow (an executive sign-off) consumes several of their outcomes. Wayfinder can only start a
flow from outside, through a webhook, so a multi-flow process loses the link between its
sessions, and no record ties the final decision to the flows, approvals and documents behind it.

## 2. Users / Personas

- **Flow designer** — composes a process from small flows that hand off to each other.
- **Operator / assignee** — owns whichever session is assigned to them.
- **Executive / endpoint approver** — decides with every upstream contribution in view.
- **Auditor / compliance officer** — traces a decision back through every contributing flow.

## 3. Goals

- A flow can hand off to one or more flows (fan-out), with typed inputs and optional documents.
- A flow can wait for contributions from several flows (fan-in), or for its own handoffs' results.
- Ownership follows the assignee; access follows existing permissions; lineage grants nothing.
- A designer can configure what happens when a contribution never arrives, using existing nodes.
- Changes requested on a contribution reopen the contributing session, as within one flow today.
- The final decision locks a lineage of contributing sessions, approvals, document hashes and
  knowledge used, and that lineage is kept as long as the decision.
- Handoffs may cross organisations, under their own permissions.
- References that cannot resolve are caught at publish, not discovered as blank values at run time.

## 4. Non-goals

- Notifications for handoffs and assignments (later, through the notification outbox).
- Extraction flows as handoff targets.
- An external ledger.

## 5. Key entities

| Entity | Lives in | New / existing | Notes |
| ------ | -------- | -------------- | ----- |
| `Case` | `packages/domain/src/entities/case.ts` | new | engine-created; groups sessions in one process |
| `HandoffNodeConfig` | `packages/domain/src/entities/flow-node.ts` | new | targets, mapping, mode, slot, assignee, carryDocuments |
| `SessionHandoff` | `packages/domain/src/entities/session-handoff.ts` | new | the lineage edge |
| `ContributionSlot` | `packages/domain/src/entities/contribution-slot.ts` | new | declared by receiving flows |
| `FieldValueSource` | `packages/domain/src/entities/field-value-source.ts` | existing | gains `contribution` |
| `ChangesRequestedTarget` | `packages/domain/src/entities/approval-record.ts` | existing | gains `contribution` |
| `ReferenceIssue` | `packages/domain/src/entities/flow-references.ts` | new | stable codes (ADR-071) |
| `DecisionLineage` | `packages/domain/src/entities/decision-lineage.ts` | new | locked into `record_snapshot` |

## 6. User stories

1. As a flow designer, publishing a flow whose step reads a field from a step that cannot precede it is refused and tells me which.
2. As a flow designer, I can add a handoff node that starts another flow, map my fields to its inputs, choose who owns it, and choose whether my flow waits.
3. As a triage designer, I can route to different flows by branch, or fan out to several.
4. As an endpoint designer, I can declare contribution slots, mark them required, and set a deadline.
5. As an endpoint approver, I see each contribution's outcome and approver, and can request changes on one contribution.
6. As the person who started a process, I can see a downstream session only if that flow's permissions let me.
7. As an auditor, I open a decision and see the whole chain behind it, with hashes for every document and the knowledge versions used.
8. As an admin, I can allow a flow to hand off to a flow in another organisation, and that flow must accept it.

## 7. Pages / surfaces affected

- Flow editor — Handoff node panel; contribution slots and handoff acceptance in flow settings; join deadline.
- Session chat — "Awaiting contributions" state with per-slot status.
- Approvals inbox — contributions in the approval subject; changes requested on a contribution.
- New Case audit / Decision lineage page.
- tRPC: `case.get`, `case.lineage`, `handoff.listForSession` (added); `flow.publish` returns reference issues; `approval.decide` accepts a contribution target.

## 8. Database changes

| Table | Change | Prefix valid? |
| ----- | ------ | ------------- |
| `app_cases` | NEW | yes (app_) |
| `app_session_handoffs` | NEW (H1); partial unique `(case_id, to_flow_id, slot)` on active rows (H4) | yes (app_) |
| `app_sessions` | add nullable `case_id`; `origin` gains `handoff` | n/a |
| `app_session_uploads` | add nullable `sha256`, `handed_off_from_upload_id` | n/a |
| `admin_role_permissions` | back-fill `flow:handoff`, `flow:handoff_cross_org` | n/a |

## 9. Architectural decisions

- ADR-071 — references resolve at publish and at load.
- ADR-075 — cases and flow handoffs.
- ADR-076 — contribution slots and joins.
- ADR-077 — decision lineage and retention.
- Assumes ADR-064, ADR-065, ADR-040, ADR-044, `033-immutable-audit-log-and-legal-hold.adr.md`, ADR-036,
  `038-organisations-as-sharing-scope.adr.md`.

## 10. Acceptance criteria

- [ ] Publish refuses `input_missing`, `input_out_of_order`, `input_unreachable`, `target_input_missing`, `target_slot_unknown`, listing all issues.
- [ ] A running session whose version has an unresolved reference gets a system message and audit event, and continues.
- [ ] A handoff node creates the target session through `StartUnattendedRun` with `origin: "handoff"`, owned by the resolved assignee, within the source's case.
- [ ] A target that does not accept the source flow refuses the handoff before any session exists; the source records `run_error`.
- [ ] The source user cannot open the target session unless `ResolveSessionAccess` allows it independently.
- [ ] Two contributions arriving together for the same case create one endpoint session, whether they fill
  the same slot or different ones.
- [ ] A join releases when required slots are filled, or at its deadline with `missing` slots; branch rules route on slot status.
- [ ] Changes requested on a contribution reopen that session; its re-completion supersedes the prior handoff row.
- [ ] A decision's `record_snapshot.lineage` lists contributing sessions, approvals, handoff hashes, document hashes and knowledge used; it cannot change after the decision.
- [ ] Retention never sweeps a session-scoped row of any session in a decided lineage that spans a handoff,
  the deciding session included, so the final approver can trace the request within the system.
- [ ] An analyse node in an endpoint flow can analyse its contributions' documents (H6).
- [ ] Cross-organisation handoffs need `flow:handoff_cross_org` and an explicit acceptance naming the source.

## 11. Out of scope / future work

- Notifications for assignees and originators.
- Extraction flows as handoff targets.
- Keeping retrieved-chunk text in lineage (only hashes and ids are kept).

## 12. Risks / open questions

- Decided lineages that span a handoff are kept indefinitely, overriding message, observation and run retention.
- Cross-organisation handoffs move data across an organisation boundary.
- Carried documents duplicate storage; pre-existing uploads appear as `unhashed`.
- Flows that publish today with dangling references will be refused at their next publish.
