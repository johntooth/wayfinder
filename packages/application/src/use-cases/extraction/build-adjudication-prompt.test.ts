import { describe, expect, it } from "vitest";
import { buildAdjudicationSystemPrompt, buildAdjudicationUserPrompt } from "./build-adjudication-prompt";

const rules = [
  { id: "has_insurance", description: "The supplier holds public liability insurance.", severity: "high" as const },
  { id: "has_abn", description: "An ABN is stated.", severity: "low" as const },
];

describe("buildAdjudicationSystemPrompt", () => {
  it("lists every rule with its id, severity and description", () => {
    const prompt = buildAdjudicationSystemPrompt({ rules, guidance: "" });

    expect(prompt).toContain("has_insurance");
    expect(prompt).toContain("high");
    expect(prompt).toContain("The supplier holds public liability insurance.");
    expect(prompt).toContain("has_abn");
  });

  it("names the four verdicts and says na needs no passage", () => {
    const prompt = buildAdjudicationSystemPrompt({ rules, guidance: "" });

    for (const verdict of ["pass", "fail", "partial", "na"]) expect(prompt).toContain(`"${verdict}"`);
    expect(prompt).toMatch(/na.*not apply/is);
  });

  it("tells the model to quote byte for byte and never invent a passage", () => {
    const prompt = buildAdjudicationSystemPrompt({ rules, guidance: "" });
    expect(prompt).toMatch(/byte for byte/i);
    expect(prompt).toMatch(/never invent/i);
  });

  it("includes the author's guidance only when there is some", () => {
    expect(buildAdjudicationSystemPrompt({ rules, guidance: "  " })).not.toContain("<how_to_read_documents>");
    expect(buildAdjudicationSystemPrompt({ rules, guidance: "Read the tender." })).toContain("Read the tender.");
  });
});

describe("buildAdjudicationUserPrompt", () => {
  it("gives the document text and what was already extracted from it", () => {
    const prompt = buildAdjudicationUserPrompt({
      filename: "acme.pdf",
      text: "Insured to £5m.",
      extracted: [{ label: "Supplier", value: "Acme Ltd" }],
      ruleIds: ["has_insurance"],
    });

    expect(prompt).toContain("[acme.pdf]");
    expect(prompt).toContain("Insured to £5m.");
    expect(prompt).toContain("Supplier: Acme Ltd");
    expect(prompt).toContain("has_insurance");
  });

  it("omits the extracted block when nothing was extracted", () => {
    const prompt = buildAdjudicationUserPrompt({ filename: "a.pdf", text: "x", extracted: [], ruleIds: ["r"] });
    expect(prompt).not.toContain("<already_extracted>");
  });
});
