# ADR-073 — Evidence Carries Its Anchor Level and a Labelled Check

- **Status**: Proposed (scoped by `analyse-node.prd.md`)
- **Date**: 2026-12-17
- **Builds on**: ADR-053 (field provenance; `verbatim` is verified), ADR-024 (operator
  correction is authoritative)
- **Extends**: `FieldSourceRef` in `packages/domain/src/entities/field-provenance.ts`

## Context

Every extracted field can carry a source reference:

```typescript
export interface FieldSourceRef {
  documentId: string;
  locator: string;
  quote?: string;
}
```

The model is asked to report the locator as free text ("a page number, a section heading, a
table cell reference or a line") and the quote byte for byte
(`build-extraction-prompt.ts`). The quote is checked with `verifyVerbatim`; the locator is
not checked. A quote that fails is handled silently: the `verbatim` stamp is left off and
nothing records that a check failed (`extract-document-fields.ts`).

When a person corrects a field, `applyFieldEdit` removes the source reference and the
derivation. The previous value survives only in the audit event's metadata.

The analyse node's whole value is that a reviewer can confirm a verdict from its cited
passage. That needs evidence whose precision is stated and whose check outcome is recorded.
The womblex evidence reference (`store/evidence.py`) shows a workable shape: no null
receipts, an explicit anchor level, a labelled check, and "a position is never searched for".

## Decision

### 1. Two optional members on `FieldSourceRef`

- `anchorLevel`: `"span" | "element" | "document"`. `span` means character offsets into the
  document's stored extracted text (`start`, `end`); `element` means a page, sheet/cell or
  heading the extractor produced; `document` means the document only. Absent reads as
  `document` with a free-text locator, which is what every historical row is.
- `check`: `"holds" | "fails" | "unchecked"`. The outcome of checking the quote (and, for
  `span`, the offsets) against the stored text when the field was written.

Both are optional, so nothing is back-filled and nothing changes meaning.

### 2. Offsets are computed, never searched for

When the quote verifies, the offsets come from where `verifyVerbatim` found it in the
stored text, and only when it occurs exactly once. A quote that occurs more than once is
recorded at `element` or `document` level instead. The model's own locator is kept as a
display hint, never as the anchor.

### 3. A failed check is labelled, not dropped

A quote that fails is stored with `check: "fails"` and the field is listed in the node's
review filter. The `verbatim` stamp is still withheld (ADR-053 unchanged). Refusing the row
was considered and rejected: it discards paid work and reads as "no evidence" when the
locator may be right.

### 4. Evidence can be re-checked later

`ReverifyRunEvidence(runId)` recomputes every check against the stored document text and
records the outcome as an audit event. The write-time label is a record, not a proof:
sources and code change. ADR-078 calls this at decision time.

### 5. A correction keeps the original

`applyFieldEdit` moves the replaced value, its source reference and its derivation into
`previous` on the field result before applying the edit. The edited field is
`human_corrected` as today; the original AI finding and its evidence remain on the record.

## Consequences

- The evidence table can show "verified passage", "located to page/section only" and
  "check failed" distinctly.
- jsonb-only change on `app_extraction_records`; no migration.
- `previous` grows a record by one entry per corrected field.
