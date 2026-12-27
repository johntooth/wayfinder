# Implementation summary — H7 Flow Handoffs Across Organisations

- **Phase doc**: `handoffs-07-cross-organisation.phase.md`
- **ADRs**: ADR-075 §6, ADR-077 §6; assumes ADR-037 and ADR-038
- **Version bump**: MINOR (new capability and permission; no schema change) — 0.50.0.
- **Release line**: alpha-4

## What was built

- Domain: `flow:handoff_cross_org` in `permission.ts`; `handoff-acceptance.ts` with `AcceptedHandoffSource` (a plain flow id, or an entry that also carries `allowCaseAnalysis`), `acceptedSourceFlowIds`, `sourceAllowsCaseAnalysis`, `acceptedSourcesFrom`, `isAnotherOrganisation` and `canNameAcrossOrganisations`; `Flow.acceptsHandoffsFrom` and the snapshot field take the wider type. `latestContributionTo` is shared by the analysis. `handoff.refused` joins the handoff audit actions. Coverage entries gain `withheld`.
- Application: `RunHandoffNode` works out whether source and target are in different organisations (each flow's owner's organisation, ADR-038). Across them, the assignee must belong to the target's organisation; a refusal, or a target that does not name the source, writes a `handoff.refused` audit event before any row exists. `SetHandoffAcceptance` saves the per-source analysis choice. `WithholdCrossOrganisationContributions` names the slots a case-wide analysis may not read; `ResolveContributionDocuments` skips them and `GetAnalyseResult` flags them.
- Web: the handoff step picker, and the acceptance editor, list another organisation's flows only for a caller holding the permission (admins always do), marked "(another organisation)"; saving a step or an acceptance that names one is refused without it. The acceptance editor adds "Let an analyse step here read its contribution documents" for such sources. The handoff step editor warns that a target in another organisation needs a named person or position. The result card and the evidence export say a withheld contribution was not read. The decision lineage page marks sessions held in another organisation.
- E2E: one group 4 spec for the lineage page, run against a production build (see Tests).

## Files

- **Created**: domain `handoff-acceptance.ts`; application `withhold-cross-organisation-contributions.ts`; web `server/flow-organisations.ts`, `components/automation/handoff-acceptance-model.ts`, `lib/e2e-fixtures-cross-organisation.ts`, `e2e/handoff-lineage-organisations.spec.ts` (each logic file with a test).
- **Modified**: domain `permission.ts`, `flow.ts`, `flow-version.ts`, `handoff-node.ts`, `session-handoff.ts`, `contribution-documents.ts`; application `run-handoff-node.ts`, `set-handoff-acceptance.ts`, `resolve-contribution-documents.ts`, `analyse-result.ts`, `analyse-evidence-table.ts`; adapters `schema/wayfinder.ts` (column type only); web `routers/handoff.ts`, `handoff-step-guard.ts`, `flow.ts`, `case.ts`, `decision-lineage-view.ts`, the handoff step editor and acceptance button, the lineage page, `container-extraction.ts`, `container.ts` (no net lines), `e2e-fixtures.ts`, `docs/features.md`.

## Migrations

None.

## Tests

Domain entities (all), application `use-cases` and `services`, adapters `auth` and `repositories`, web `components`, `server`, `lib` and `app`, with type-checks for domain, application, adapters, web and the API. `./validate.sh` passes (OSV and Semgrep scans skipped, not available locally), and so does the whole e2e suite against a production build. E2E: `handoff-lineage-organisations.spec.ts` (group 4, navigation state across a page load) opens a seeded decision whose lineage includes a session held in another organisation and checks it is marked before and after a reload.

## Deviations from the phase doc

- **No migration.** The phase calls for one that back-fills the permission to the Global Admin role only. Global Admin holds every permission through the wildcard in code (`seed-roles.ts` stores no grants for it), so there is nothing to back-fill, and the acceptance column is already jsonb, so widening its entries needs no schema change. Plain ids stored before this stay valid and mean "analysis off".
- **The assignee is checked, not resolved, in the target organisation.** The reporting-line and position-holder lookups are not scoped to an organisation, so the person they return is checked afterwards and the handoff is refused if they are elsewhere. A supervisor or "source owner" assignee is therefore always refused across organisations; the editor warns about this.
- **No permission check at run time.** An unattended run has no author to ask, so the permission is enforced when a step or acceptance is saved. Revoking it later does not stop a step already saved.
- **A slot's `sourceFlowIds` list is not gated by the permission.** Naming a source there only narrows who may fill the slot, and a handoff still needs the target's acceptance, which is gated.
- **`allowCaseAnalysis` is read from the acceptance of the analysing session's published version**, and that acceptance names the contributing flow. "That organisation's acceptance" has no other reading, since only the receiving flow keeps an acceptance list.
- **The lineage page's hide-unless-access rule is unchanged** (ADR-077 §6 already did this from H3); H7 adds the marker. Whose session counts as "another organisation" is read when the page loads, comparing each session's assignee's organisation with the deciding session's assignee's.
- **The e2e spec cannot assert the summary-only view.** The E2E user is an admin, and oversight reads every session, so that rule is covered at the router (`case.test.ts`). It also does not switch organisation; the organisation admin screens are covered by their own spec.
- **The seed teardown now also deletes sessions of other users on the admin's flows**, since the seeded partner's session sits on one.
- **Component tests are model tests**, as the repo has no component harness.
- **API:** the API's analyse result is not given the organisation check, as it is not given coverage (H6).

## QA remediation

- The e2e seed (`seedCrossOrganisationLineage`) started sessions on an unpublished flow, so `POST /api/test/seed`
  returned 500 and every e2e spec would fail at the seed step. The seed now publishes the flow and records a version
  first. `handoff-lineage-organisations.spec.ts` was then run and passes.
