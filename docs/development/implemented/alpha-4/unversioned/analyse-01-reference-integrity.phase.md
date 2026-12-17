# Phase — A1 Reference Integrity at Publish and at Load

- **Status**: Implemented
- **Version**: not bumped on the fork; set when sent upstream (upstream bump: MINOR — new phase; **no schema change, no migration**)
- **PRD**: `docs/development/prd/flow-handoffs-and-decision-lineage.prd.md` (also required by `analyse-node.prd.md`)
- **ADRs**: ADR-071 (references resolve at publish and at load)
- **Sequence**: thread A1 of `_delivery-plan-analyse-then-handoffs.md`; no dependencies. The analyse
  node's document set (A4) and handoff mappings (H1, H4) rely on it.

## 1. Problem

A `step_field` or `trigger_input` reference that cannot be resolved reads as `""` at run time
(`lookupStepField`, `packages/application/src/services/resolve-field-values.ts`). Publishing does not
check that a reference names an upstream node and a field it produces. The analyse node's document set,
handoff mappings and contribution slots depend on references that are guaranteed to resolve.

## 2. Goals

- Publish refuses any reference that cannot resolve, listing every issue with a stable code.
- Loading a version re-checks it; a not-yet-started session is refused, a running one is told and continues.
- Run-time misses are recorded, not silent.

## 3. Non-goals

- Handoff and slot checks themselves (the checker is extensible; `target_input_missing` is wired in H1,
  `target_slot_unknown` in H4).
- Changing any value a running session already resolves.

## 4. Approach

A pure `checkFlowReferences` in the domain walks every `FieldValueSource` in every node config and
computes upstream sets with `reachableNodeIds` (`packages/domain/src/entities/flow-graph.ts`) over the
reversed edges. `PublishFlowVersion` calls it and refuses with `VALIDATION_FAILED`. Session start and
resume call it against the pinned version. The resolver records misses on `ai_payload.unresolvedReferences`
and writes `flow.reference_unresolved` audit events.

## 5. Key entities / files

- `packages/domain/src/entities/flow-references.ts` (new) — `ReferenceIssue`, `checkFlowReferences`
- `packages/domain/src/entities/flow-graph.ts` — reused
- `packages/domain/src/entities/session-message.ts` — `AiTurnPayload.unresolvedReferences`
- `packages/application/src/use-cases/flow/publish-flow-version.ts` — refuse on issues
- `packages/application/src/services/resolve-field-values.ts` — record misses
- Session start/resume use cases in `packages/application/src/use-cases/session/` — load-time check
- `apps/web` — flow editor shows publish issues against the nodes they name

## 6. Implementation steps (test-first per CLAUDE.md)

1. `flow-references.test.ts`: fixtures for each code, including a branch where the referenced node is a
   sibling (`input_unreachable`), cycles, and trigger inputs.
2. Implement `checkFlowReferences`.
3. `publish-flow-version.test.ts`: refusal lists all issues by node name; a clean flow publishes unchanged.
4. Load-time tests: unstarted session refused; running session gets a system message and audit event.
5. Resolver tests: a miss is recorded and still returns `""`.
6. Flow editor: show the publish issues against the nodes they name (component test).

## 7. Acceptance criteria

- [ ] `input_missing`, `input_out_of_order` and `input_unreachable` are produced by the checker for their fixtures.
- [ ] Publish collects every issue before refusing.
- [ ] A running session is never halted by a load-time issue.
- [ ] Existing published versions are not altered.

## 8. Playwright e2e

None. No behaviour falls in the six groups of `docs/guides/e2e-test-policy.md`; covered by domain,
use-case and component tests.

## 9. Migration

None.

## 10. Risks / open questions

- Flows that publish today with dangling references are refused at their next publish.

## 11. Change summary (approved)

Approved as part of the delivery plan's approved change summary (§8 of `_delivery-plan-analyse-then-handoffs.md`).

A flow can no longer be published, or a session started on it, while a step reads a value that cannot
resolve. A running session is told once and carries on, and a read that finds nothing at run time is
recorded instead of passing silently.

- **Business rules changing**
  - Publish refuses every `step_field` reference to a missing node, a missing field, a later step or a
    sibling branch, and every `trigger_input` the flow does not declare, listing all issues by step name.
  - Starting a session (live or test) on a version that fails the same check is refused with the same codes.
  - A running session whose pinned version fails the check gets one system message and a
    `flow.reference_unresolved` audit event per distinct set of issues, and is never halted.
  - A step that reads a value which found nothing records `ai_payload.unresolvedReferences` and an audit event; the value stays blank.
- **UI** — the flow editor canvas warns, while drawing, about every reference publish would refuse.
- **Database & migration** — none (`ai_payload` is jsonb).
- **Out of scope** — handoff and slot codes; email-template placeholders.
- **Version** — upstream bump: MINOR (new phase, no schema change). Not bumped on the fork.
