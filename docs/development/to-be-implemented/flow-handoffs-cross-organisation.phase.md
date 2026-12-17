# Phase — Flow Handoffs Across Organisations

- **Status**: Awaiting review
- **Target version**: 0.55.0 (bump: MINOR — new capability and permission; back-fill migration)
- **PRD**: `docs/development/prd/flow-handoffs-and-decision-lineage.prd.md`
- **ADRs**: ADR-075 §6, ADR-077 §6; assumes ADR-037 and `038-organisations-as-sharing-scope.adr.md`
- **Sequence**: phase 6 of 8; depends on phase 5 (`flow-handoffs-joins.phase.md`)

## 1. Problem

Processes can span organisations on one install, but handoffs are limited to one organisation, and
configuring a cross-organisation handoff needs its own permission and explicit agreement on both sides.

## 2. Goals

- `flow:handoff_cross_org` permission to configure a target or acceptance in another organisation.
- Both sides must name each other: the source targets the flow, the target's acceptance lists the source flow.
- The assignee is resolved within the target organisation.
- The lineage view shows another organisation's sessions as payload, outcome and hashes unless the
  viewer has access.

## 3. Non-goals

- Cross-install handoffs.
- Notifications.

## 4. Approach

Extend the acceptance and permission predicates from phase 4 with the organisation check, resolving each
flow's organisation from its owner as ADR-038 does. Assignee resolution is scoped to the target
organisation's directory and HR data.

## 5. Key entities / files

- `packages/domain/src/entities/permission.ts` — `flow:handoff_cross_org`
- `packages/domain/src/entities/session-handoff.ts` — cross-organisation predicate
- `packages/domain/src/entities/organisation-resolution.ts` — reused
- `packages/application/src/use-cases/automation/run-handoff-node.ts`
- `packages/adapters/src/auth/seed-roles.ts`
- `apps/web` — handoff target picker shows other organisations' flows only with the permission

## 6. Implementation steps (test-first per CLAUDE.md)

1. Domain tests: cross-organisation predicate requires the permission and an acceptance list that names
   the source flow; an absent or non-matching list never matches.
2. Use-case tests: assignee resolved in the target organisation; refusal writes `run_error` and an audit event.
3. Implement, seed, back-fill.
4. Component tests for the target picker and acceptance editor.

## 7. Acceptance criteria

- [ ] Without the permission, other organisations' flows cannot be targeted or accepted.
- [ ] A cross-organisation handoff without a matching acceptance is refused before any row exists.
- [ ] The lineage view hides another organisation's transcript from viewers without access.

## 8. Playwright e2e

Group 4 (navigation state across a page load, including organisation switching) applies to the lineage
page: one spec that opens a cross-organisation case, switches organisation, reloads, and asserts which
sessions show in full and which show payload, outcome and hashes only.

## 9. Migration

Generated: back-fill `flow:handoff_cross_org` to the Global Admin role only. Additive; no declaration.

## 10. Risks / open questions

- Data crosses an organisation boundary by design; the acceptance list is the control.
