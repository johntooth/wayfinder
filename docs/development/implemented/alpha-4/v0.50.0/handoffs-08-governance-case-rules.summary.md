# Implementation summary — H8 Governance: Distinct Approvers Within a Case and Re-checks Through Lineage

- **Phase doc**: `handoffs-08-governance-case-rules.phase.md`
- **ADRs**: ADR-078 §1–§3, ADR-076, ADR-077
- **Version bump**: MINOR (new capability; no migration) — 0.50.0.
- **Release line**: alpha-4

## What was built

- Domain: `separationOfDuties.distinctInCase` joins the rule set. `evaluateSeparationOfDuties` takes `caseApprovers` (who decided an approval in the case's other sessions, with the flow they decided it in) and refuses a candidate who is one of them, naming that flow. A session outside any case has none, so the rule is satisfied.
- Application: `SeparationOfDutiesCheck` reads the case's other sessions from the handoff rows and their decided approvals, only when the rule is on, so assignment, reassignment, off-system nomination and decision all enforce it through the one check; a decision that breaks it is refused with `SEPARATION_OF_DUTIES` and audited as before. `DecisionGovernance.recheckLineage` re-checks, with `ReverifyRunEvidence`, every analyse run the decision's lineage lists (except one already re-checked as the subject), returning per-session results. `DecideApproval` records them as `lineageEvidenceRecheck` in the `approval.decided` audit event; `GetDecisionChecks` returns them as `lineageEvidence` for the modal.
- Web: the approval step panel gains "Whoever decided another contribution to the same case"; the decision modal lists, for each contributing session, whether its quoted evidence still holds, no longer matches, or could not be read again.

## Files

- **Modified**: domain `separation-of-duties.ts`; application `separation-of-duties-check.ts`, `decision-governance.ts`, `decide-approval.ts`, `get-decision-checks.ts`; web `approval-config-mapping.ts`, `node-config-values.ts`, `approval-separation-settings.tsx`, `decision-checks-model.ts`, `container-approval-use-cases.ts`, `container.ts` (no net lines), `docs/features.md`. Each with its test.

## Migrations

None.

## Tests

Domain entities (all), application `use-cases` and `services`, web `components`, `server`, `lib` and `app`, with type-checks for domain, application, adapters, web and the API. `./validate.sh` passes (OSV and Semgrep scans skipped, not available locally), and so does the whole e2e suite against a production build. The phase lists no e2e group, so it adds no spec.

## Deviations from the phase doc

- **The case rule counts any decided approval in the case's other sessions**, whatever its outcome, since a person who rejected or returned one has still "decided" it. Pending approvals do not count.
- **The decision's lineage is read twice**: once for the re-check and once to freeze it into the record, so a decision does one extra round of reads. This keeps the freezing step as it was.
- **A run that cannot be re-checked, or a lineage that cannot be read, is left out of the re-check rather than blocking the decision**, as for the subject's own run (ADR-078 §3). The re-check happens only for an approval, not a rejection.
- **A run in the deciding session itself that is not the approval's subject** is re-checked too, since the lineage lists it.
- **Only a decision that follows a handoff has a lineage**; an approval in a session outside any case re-checks just its subject as before.
- **Component tests are model tests** (`decision-checks-model`, `approval-config-mapping`), as the repo has no component harness.
- **The API container** does not wire the case rule or lineage re-check, as it does not build the approval use cases.
