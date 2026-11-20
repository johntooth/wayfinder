import { describe, expect, it } from "vitest";
import type { ExtractionField, ExtractionRecord } from "@wayfinder/domain";
import { runFacts } from "./run-facts";

const field = (key: string, label: string, options?: string[], multiple = false): ExtractionField => ({
  field: { key, label, type: "text", optional: false, raw: "", ...(options ? { options, multiple } : {}) },
  instruction: "",
  doneWhen: null,
});

const record = (label: string, values: Record<string, string>): ExtractionRecord => ({
  id: label,
  label,
  fields: Object.entries(values).map(([key, value]) => ({ key, value, confidence: 0.9, rationale: "" })),
  sourceDocumentIds: [],
});

describe("runFacts", () => {
  // Counted here rather than by the model, which miscounts a long digest.
  it("counts records, filled values and each option's records by name", () => {
    const fields = [
      field("regions", "Regions Served", ["North", "South", "East"], true),
      field("compliance", "Compliance", ["Met", "Met with conditions", "Not met"]),
      field("price", "Price"),
    ];
    const records = [
      record("Acme", { regions: "North, South", compliance: "Met", price: "$10" }),
      record("Globex", { regions: "South and East", compliance: "Met with conditions", price: "" }),
      record("Initech", { regions: "East", compliance: "Partly", price: "" }),
    ];

    const facts = runFacts(fields, records);

    expect(facts).toContain("Records: 3");
    expect(facts).toContain("  - North: 1 (Acme)");
    expect(facts).toContain("  - South: 2 (Acme; Globex)");
    expect(facts).toContain("  - East: 2 (Globex; Initech)");
    expect(facts).toContain("  - Met: 1 (Acme)");
    expect(facts).toContain("  - Not met: 0");
    expect(facts).toContain("  - another answer: 1 (Initech)");
    expect(facts).toContain("Price: given by 1 of 3");
  });

  it("does not split a single-choice answer that contains a separator word", () => {
    const facts = runFacts([field("compliance", "Compliance", ["Met", "Met with conditions"])], [record("Acme", { compliance: "Met with conditions" })]);

    expect(facts).toContain("  - Met with conditions: 1 (Acme)");
    expect(facts).toContain("  - Met: 0");
  });
});
