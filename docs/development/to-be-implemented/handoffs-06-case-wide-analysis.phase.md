# Phase — H6 Analysing a Case's Contributions

- **Status**: Awaiting review
- **Version**: not bumped on the fork; set when sent upstream (upstream bump: MINOR — new feature; **no migration**)
- **PRD**: `docs/development/prd/analyse-node.prd.md` §11, `docs/development/prd/flow-handoffs-and-decision-lineage.prd.md`
- **ADRs**: ADR-072 (consequences), ADR-074, ADR-076
- **Sequence**: thread H6 of `_delivery-plan-analyse-then-handoffs.md`; after A6 and H4

## 1. Problem

An endpoint flow's analyse node can only read uploads from its own session, so the rubric and findings
cannot cover what the contributing flows supplied.

## 2. Goals

- The analyse node's document set can include contribution documents: per slot, uploads and generated
  documents of the contributing session and any carried copies.
- Coverage reports each contribution's documents separately, including `missing` slots.
- Findings can span contributions, and each finding names the contributions its records came from.
- Evidence from a contributing session cites that session.

## 3. Non-goals

- Granting the endpoint session's users access to contributing sessions; documents are read by the run,
  and the evidence table shows what the run cited.
- Cross-organisation contributions (H7 decides what crosses).

## 4. Approach

`AnalyseNodeConfig.documentSet` gains a `contribution` source naming a slot and which document kinds to
include. The reference checker (A1) validates the slot as it does for `contribution` value sources (H4).
The run resolves the documents at start from the handoff rows and records each document's source session
and hash (H2), so lineage (H3) lists them.

## 5. Key entities / files

- `packages/domain/src/entities/flow-node.ts` — `AnalyseNodeConfig.documentSet` `contribution` source
- `packages/domain/src/entities/flow-references.ts` — slot validation for document sets
- `packages/domain/src/entities/finding.ts` — contribution attribution in coverage
- `packages/application/src/use-cases/session/run-analyse-node.ts` — resolve contribution documents
- `apps/web` — document set picker lists slots; coverage and evidence show the contribution

## 6. Implementation steps (test-first per CLAUDE.md)

1. Domain tests: document set resolution over slots; coverage per contribution including `missing`;
   reference checker refuses an unknown slot in a document set.
2. Use-case tests: a fixture case with two contributions yields one finding spanning records from both,
   attributed to each.
3. Implement.
4. Component tests for the picker and the coverage display.
5. Update `docs/features.md`.

## 7. Acceptance criteria

- [ ] An analyse node in an endpoint flow analyses documents from every selected slot.
- [ ] A planted cross-contribution pattern yields one finding naming both contributions.
- [ ] Coverage lists a `missing` slot with no documents rather than omitting it.
- [ ] Each cited passage names the session it came from.

## 8. Playwright e2e

None; covered by domain, use-case and component tests.

## 9. Migration

None.

## 10. Risks / open questions

- The endpoint run reads documents its own users may not be allowed to open; the evidence table shows only
  cited passages. Confirm with the PRD owner that cited passages may be shown to endpoint users.
