# Implementation summary — A1 Reference Integrity at Publish and at Load

- **Phase doc**: `analyse-01-reference-integrity.phase.md`
- **ADR**: ADR-071
- **Upstream version bump**: MINOR (new phase, no schema change). Not bumped on the fork.
- **Release line**: alpha-4

## What was built

- A pure `checkFlowReferences` in the domain that walks every `step_field` and `trigger_input`
  source (auto and MCP request fields, AI task inputs, scheduled anchor and spec) and reports
  `input_missing`, `input_out_of_order` and `input_unreachable`. Upstream is computed with
  `reachableNodeIds` over the reversed edges; a cycle that reaches the reader counts as upstream.
- `PublishFlowVersion` collects every issue and refuses with `VALIDATION_FAILED`, listing them by step name.
- `StartSession` runs the same check against the pinned snapshot (trigger inputs read from the snapshot,
  not the live flow) or, for a test run, the live draft, and refuses an unstarted session.
- `GetSessionForTurn` returns `referenceIssues` for the pinned version. The chat stream route hands
  them to `SessionReferenceReporter`, which writes one system message and one audit event per distinct
  issue set (deduplicated against the last 30 messages) and never halts the turn.
- `resolveFieldValues` reports each reference that found nothing through `onUnresolvedReference`; the
  auto, MCP and AI task runners pass them to the reporter, which records `ai_payload.unresolvedReferences`
  and `flow.reference_unresolved`. A hand-started session's blank trigger inputs are not reported.
- The flow editor canvas shows a `ReferenceIssuesWarning` using the same checker client-side.

## Files

- **Created**: `packages/domain/src/entities/flow-references.ts` (+ test);
  `packages/application/src/services/session-reference-reporter.ts` (+ test);
  `packages/application/src/use-cases/session/get-session-for-turn-references.test.ts`;
  `apps/web/src/components/canvas/reference-issues-warning.tsx`.
- **Modified**: domain `session-message.ts`, `entities/index.ts`; application `publish-flow-version.ts`,
  `start-session.ts`, `get-session-for-turn.ts`, `resolve-field-values.ts`, `run-auto-node.ts`,
  `run-mcp-node.ts`, `run-ai-task-node.ts`, services index; web `container.ts`,
  `container-automation.ts`, `container-skills-mcp.ts`, the stream route, `canvas-guidance.ts`,
  `flow-canvas-viewport.tsx`; tests in `flow-version.test.ts`, `session.test.ts`,
  `resolve-field-values.test.ts`, `run-auto-node.test.ts`, `canvas-guidance.test.ts`.

## Migrations

None.

## Tests

Domain checker fixtures for every code, cycles and trigger inputs; publish refusal and clean publish;
start-session refusal (pinned, snapshot trigger inputs, test run); load-time issues on the turn
read; resolver misses; reporter dedupe; canvas model. Only the touched packages' suites were run;
the full `validate.sh` is left to CI.

## E2E

None. No behaviour falls in the six groups of `docs/guides/e2e-test-policy.md`; covered at the domain,
use-case and canvas-model layers.

## Known limitations

- The canvas warning is covered by its pure model test; there is no component render test because the
  web package has no DOM test environment.
- Dedupe of the load-time message looks at the last 30 messages, so a very long session can see the
  same notice again after 30 further messages.
- `flow.update` sets the flow to `published` before the version publish runs, so a refused publish
  leaves the flow marked published with its previous version live. This predates A1 (the verbatim and
  imported-dependency refusals behave the same way); starting a session on it is refused by the new check.
- Email-template placeholders (`{{ step.field }}`) are not checked.
- Legacy published versions that contain dangling references now refuse new sessions until republished.
