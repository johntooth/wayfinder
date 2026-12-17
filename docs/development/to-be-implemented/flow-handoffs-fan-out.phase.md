# Phase — Flow Handoffs: Fan-out, Cases and Decision Lineage

- **Status**: Awaiting review
- **Target version**: 0.53.0 (bump: MINOR — schema change)
- **PRD**: `docs/development/prd/flow-handoffs-and-decision-lineage.prd.md`
- **ADRs**: ADR-075 (cases and flow handoffs), ADR-077 (decision lineage and retention), ADR-071
- **Sequence**: phase 4 of 8; depends on phase 0 (`reference-integrity.phase.md`)

## 1. Problem

A flow cannot start another flow from inside Wayfinder, sessions in one process are not linked, and a
decision records nothing about the flows, documents and knowledge behind it.

## 2. Goals

- `handoff` node with one or more targets in `continue` mode (wait mode is phase 5).
- Engine-created cases; `case_id` inherited by every handed-off session.
- Target sessions started through `StartUnattendedRun` with `origin: "handoff"`, owned by the resolved assignee.
- Target opt-in (`acceptsHandoffsFrom`) and the `flow:handoff` permission.
- Content hashes on uploads and generated documents; optional `carryDocuments` copies.
- Knowledge hashes in the version snapshot; retrieved chunks recorded per turn.
- Lineage locked into `record_snapshot` on decision; retention follows the decision.
- Case audit / Decision lineage page.

## 3. Non-goals

- Joins, slots, wait mode, deadlines, contribution change requests (phase 5).
- Cross-organisation handoffs (phase 6).
- Notifications.

## 4. Approach

The handoff node's use case re-runs the reference checker (phase 0) against the target's current
published version, checks acceptance and permission, then creates the handoff row and calls
`StartUnattendedRun`. Assignee resolution reuses `suggest-approver.ts` modes plus `source_owner`. Access is
not granted by lineage: `ResolveSessionAccess` is unchanged. At decision, `decide-approval.ts` calls a pure
`buildDecisionLineage` over handoff rows, approvals, uploads and knowledge records and stores it in
`record_snapshot.lineage`. The retention guard reads lineage membership before sweeping a session.

## 5. Key entities / files

- `packages/domain/src/entities/` — `case.ts`, `session-handoff.ts`, `decision-lineage.ts` (new);
  `flow-node.ts` (`HandoffNodeConfig`); `session.ts` (`SessionOrigin` gains `handoff`, `caseId`);
  `session-message.ts` (`retrievedChunks`); `flow-version.ts` (knowledge hashes); `permission.ts`
- `packages/application/src/use-cases/automation/` — `run-handoff-node.ts` (new), `start-unattended-run.ts`
- `packages/application/src/use-cases/approvals/decide-approval.ts` — lineage on decision
- `packages/application/src/use-cases/retention/apply-retention-policies.ts` — lineage rule
- `packages/application/src/use-cases/flow/publish-flow-version.ts` — knowledge hashes
- `packages/domain/src/ports/hybrid-retriever.ts` and its adapter — return chunk version ids
- `packages/adapters/src/db/schema/wayfinder.ts`, `packages/adapters/src/auth/seed-roles.ts`
- `apps/web` — handoff node panel, acceptance setting, Case audit page; routers `case`, `handoff`

## 6. Implementation steps (test-first per CLAUDE.md)

1. Domain tests: `buildDecisionLineage` walks only contributing sessions; lineage is unchanged after
   decision; `unhashed` for uploads without a hash; acceptance and permission predicates.
2. Use-case tests: handoff creates one row and one session with the right owner, origin, case and inputs;
   refused handoff creates nothing and sets `run_error`; source user gets no access by lineage;
   `carryDocuments` copies with `handed_off_from_upload_id` and hashes; retention skips lineage members.
3. Retrieval tests: retrieved chunks recorded with chunk version and score.
4. Implement domain, use cases, adapters, migration, seed and back-fill.
5. Component tests for the editor panel and the Case audit page (full view vs payload-and-hash view).
6. Update `docs/features.md`.

## 7. Acceptance criteria

- [ ] Handoff sessions carry `origin: "handoff"`, `trigger_source_id` = handoff id, and `case_id`.
- [ ] A target that does not accept the source refuses before any row is written.
- [ ] Handoff audit events carry `case_id` and join the hash chain.
- [ ] A decision's lineage lists sessions, approvals, handoff hashes, document hashes and knowledge used.
- [ ] Retention never sweeps a lineage member before its deciding session.

## 8. Playwright e2e

Group 3 (file upload and download) applies to `carryDocuments`: one spec that uploads in the source flow,
hands off, and downloads the carried copy in the target session. Everything else is unit, use-case and
component tests.

## 9. Migration

Generated, additive:

- New `app_cases` and `app_session_handoffs` (columns per ADR-075 §4).
- `app_sessions`: nullable `case_id` (FK `app_cases`, `on delete set null`), index on `case_id`.
- `app_session_uploads`: nullable `sha256 text`, nullable `handed_off_from_upload_id uuid`.
- Back-fill `flow:handoff` into the roles that hold `flow:webhook_trigger`.

No destructive or blocking statements.

## 10. Risks / open questions

- Retention holds contributing sessions longer than their own policy.
- Carried documents duplicate storage.
