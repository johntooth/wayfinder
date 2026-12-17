# Implementation summary — A3 Evidence Anchors, Check Labels and Corrections That Keep Originals

- **Phase doc**: `analyse-03-evidence-anchors-and-corrections.phase.md`
- **ADR**: ADR-073
- **Upstream version bump**: MINOR (new phase, no schema change). Not bumped on the fork.
- **Release line**: alpha-4

## What was built

- Domain: `FieldSourceRef` gains `anchorLevel`, `start`, `end`, `check`; `anchorSourceRef` (new
  `evidence-anchor.ts`) checks a quote against document text and anchors it; `ExtractionFieldResult`
  gains `previous`, written by `applyFieldEdit` and kept from the first correction.
- Application: `extractDocumentFields` anchors every resolved source reference against the whole
  document text (not the part the model read, so offsets stay valid when a record is read in parts);
  new `ReverifyRunEvidence` recomputes labelled checks and audits the ones that changed.

## Files

- **Created**: domain `evidence-anchor.ts` (+ test); application `reverify-run-evidence.ts` (+ test).
- **Modified**: domain `field-provenance.ts`, `extraction-record.ts`, `entities/index.ts`, `extraction-record.test.ts`;
  application `extract-document-fields.ts`, `extraction/index.ts`, `extract-document-fields.test.ts`,
  `edit-record-field.test.ts`.

## Migrations

None. `app_extraction_records.fields` is jsonb and is written whole.

## Tests

Anchor selection (single, repeated, missing, empty, no quote, case and whitespace not forgiven);
`previous` on edit including a second correction and a field with no evidence; extraction anchoring
including a record read in parts; re-verification of changed, unchanged, newly holding, legacy and
unreadable fields. Domain and application suites were run in full; web and API type-checked.

## E2E

None. No user-visible surface ships in this thread; covered at the domain and use-case layers.

## Known limitations

- The match position lives in `evidence-anchor.ts` rather than being returned by `verifyVerbatim`, which
  stays a boolean; its callers and the verbatim rules are unchanged.
- No extractor produces page or heading elements yet, so `element` level is part of the type but is not
  written; every non-span reference is `document` level.
- Offsets index the text the extractor returns for the document, so re-verification re-extracts it;
  an extractor change can move offsets or flip a check, which is what re-verification reports.
- A quote check is a presence check on the cited passage; whether the value sits inside the quote
  remains the separate `verbatim` rule.
- Fields written before this thread carry no `check` and are skipped by re-verification.
- Standalone extraction runs also record anchors and checks; no standalone screen shows them.
