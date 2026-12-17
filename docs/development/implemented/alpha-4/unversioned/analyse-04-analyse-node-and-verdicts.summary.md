# Implementation summary — A4 Analyse Node and Rule Verdicts (engine)

- **Phase doc**: `analyse-04-analyse-node-and-verdicts.phase.md`
- **ADRs**: ADR-072, ADR-073
- **Upstream version bump**: MINOR (new node type, no schema change). Not bumped on the fork.
- **Release line**: alpha-4

## What was built

- Domain: `analyse` node type and `AnalyseNodeConfig` (`analyse-node.ts`: rules, severity, review threshold,
  verdict parsing, the reserved output fields, the extraction schema built from fields only, and the
  needs-review rule); `verdict` field type; `selectUploadsForSteps`; `PendingExecution.extractionRunId`;
  reference checks for an analyse step's `documentSteps`; `PendingExtractionRunSource` port;
  `findSessionRun` on the run repository.
- Shared: the adjudication result schema built from the step's rule ids.
- Application: `AdjudicateRun` (one verdict per rule per document, anchored to its passage, receipts reused
  for unchanged documents and rules), `analyseSessionRunSupport`, `RunAnalyseNode` (starts the run, parks the
  session), `SettleAnalyseRuns` (resumes sessions whose run has ended), `GetAnalyseResult`, `OverrideVerdict`,
  `buildAnalyseStepOutput`; `ApplyAutoNodeResult` accepts explicit step fields; the unattended driver runs
  analyse steps.
- Adapters: session query for runs sessions are waiting on; `findSessionRun`; `analyse` in the node type enum.
- Web: container wiring, scheduler tick settles analyse runs, `analyse.getResult` / `analyse.overrideVerdict`
  (owner, admin and approver may read; owner and admin may correct), chat turn dispatch and polling.
- API worker: `AdvanceBatchRuns` is given the session-run support so the background worker advances them.

## Migrations

None. The node type column is text; `db:generate` reported no schema changes.

## Tests

Domain (config, verdict parsing, review rule, upload attribution, reference checks), shared (adjudication
schema), application (adjudicate, run-analyse-node, settle, results and overrides, prompt, unattended driver,
apply-auto-node-result), adapters (pending-run query shape), web (tick route, analyse router). Domain, shared,
application, adapters, API and the touched web suites were run in full; web and API type-checked.

## E2E

None. The download spec ships with the evidence table in A5; this thread is covered at the use-case and router layers.

## Known limitations

- No editor panel: an analyse step can only be configured through flow JSON until A5.
- Not gated by a feature flag.
- Test-mode sessions are not pinned to a flow version, so they cannot run analyse steps.
- A run that pauses (preview or cost ceiling) leaves the session waiting until the run is continued.
- A document too large for one call is failed, not split.
- The adjudication model is the chat model.
- A corrected verdict is never listed as needing review; `na` needs no passage; `partial` is always listed.

## Deviations

- `AnalyseNodeConfig` lives in `analyse-node.ts` with the node helpers rather than in `flow-node.ts`.
- The adjudication prompt is in its own `build-adjudication-prompt.ts`.
- Session uploads carry no step link, so `documentSteps` is resolved from the time window of each step's messages.
