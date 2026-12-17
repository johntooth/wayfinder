import type { FieldSourceRef } from "./field-provenance";

// Anchors a source reference to the document text it cites (ADR-073 §1–§3).
//
// A position is never searched for. The quote is checked byte for byte, and only
// a quote that occurs exactly once yields offsets — those offsets are where that
// one occurrence sits. A quote that repeats could point at any of its
// occurrences, so it stays at document level rather than guess. The model's own
// locator is returned untouched as a display hint, never as the anchor.
//
// A quote that is not found is labelled `fails` and the reference is kept: the
// locator may still be right, and refusing the row would discard paid work.
export const anchorSourceRef = (sourceRef: FieldSourceRef, documentText: string): FieldSourceRef => {
  const { anchorLevel: _level, start: _start, end: _end, check: _check, ...reported } = sourceRef;
  const quote = reported.quote ?? "";
  if (quote.length === 0) return { ...reported, anchorLevel: "document", check: "unchecked" };

  const first = documentText.indexOf(quote);
  if (first === -1) return { ...reported, anchorLevel: "document", check: "fails" };

  const occursAgain = documentText.indexOf(quote, first + 1) !== -1;
  if (occursAgain) return { ...reported, anchorLevel: "document", check: "holds" };

  return {
    ...reported,
    anchorLevel: "span",
    start: first,
    end: first + quote.length,
    check: "holds",
  };
};
