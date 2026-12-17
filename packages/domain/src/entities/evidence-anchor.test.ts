import { describe, expect, it } from "vitest";
import { anchorSourceRef } from "./evidence-anchor";

const documentText = "Intro line.\nSupplier: Acme Ltd (reg. 4482)\nSigned on 3 May.";

describe("anchorSourceRef", () => {
  it("anchors a quote that occurs once to its character span", () => {
    const quote = "Supplier: Acme Ltd (reg. 4482)";
    const anchored = anchorSourceRef({ documentId: "d1", locator: "page 1", quote }, documentText);

    const start = documentText.indexOf(quote);
    expect(anchored).toEqual({
      documentId: "d1",
      locator: "page 1",
      quote,
      anchorLevel: "span",
      start,
      end: start + quote.length,
      check: "holds",
    });
    expect(documentText.slice(anchored.start, anchored.end)).toBe(quote);
  });

  it("keeps a quote that occurs more than once at document level, with no offsets", () => {
    const repeated = "Fee: 10.\nFee: 10.";
    const anchored = anchorSourceRef({ documentId: "d1", locator: "p2", quote: "Fee: 10." }, repeated);

    expect(anchored.check).toBe("holds");
    expect(anchored.anchorLevel).toBe("document");
    expect(anchored).not.toHaveProperty("start");
    expect(anchored).not.toHaveProperty("end");
  });

  it("labels a quote that is not in the text as failed and never searches for a position", () => {
    const anchored = anchorSourceRef(
      { documentId: "d1", locator: "p1", quote: "Supplier: Acme Limited" },
      documentText,
    );

    expect(anchored.check).toBe("fails");
    expect(anchored.anchorLevel).toBe("document");
    expect(anchored).not.toHaveProperty("start");
  });

  it("does not forgive case or whitespace differences", () => {
    const anchored = anchorSourceRef(
      { documentId: "d1", locator: "p1", quote: "supplier:  acme ltd" },
      documentText,
    );
    expect(anchored.check).toBe("fails");
  });

  it("marks a reference with no quote as unchecked", () => {
    const anchored = anchorSourceRef({ documentId: "d1", locator: "p1" }, documentText);
    expect(anchored.check).toBe("unchecked");
    expect(anchored.anchorLevel).toBe("document");
  });

  it("marks an empty quote as unchecked", () => {
    const anchored = anchorSourceRef({ documentId: "d1", locator: "p1", quote: "" }, documentText);
    expect(anchored.check).toBe("unchecked");
  });

  it("keeps the model's locator as a display hint untouched", () => {
    const anchored = anchorSourceRef(
      { documentId: "d1", locator: "  section 3, para 2 ", quote: "Signed on 3 May." },
      documentText,
    );
    expect(anchored.locator).toBe("  section 3, para 2 ");
  });
});
