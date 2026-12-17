import { describe, expect, it } from "vitest";
import { buildAdjudicationResultSchema } from "./adjudication";

const verdict = (overrides: Record<string, unknown> = {}) => ({
  verdict: "pass",
  confidence: 90,
  rationale: "The certificate is attached.",
  sourceRef: { locator: "page 2", quote: "Insured to £5m" },
  ...overrides,
});

describe("buildAdjudicationResultSchema", () => {
  const schema = buildAdjudicationResultSchema(["has_insurance", "has_abn"]);

  it("requires an entry for every rule", () => {
    const parsed = schema.safeParse({ has_insurance: verdict() });
    expect(parsed.success).toBe(false);
  });

  it("parses a verdict with its confidence, rationale and cited passage", () => {
    const parsed = schema.safeParse({ has_insurance: verdict(), has_abn: verdict({ verdict: "fail" }) });

    expect(parsed.success).toBe(true);
    expect(parsed.data?.has_insurance).toEqual({
      verdict: "pass",
      confidence: 90,
      rationale: "The certificate is attached.",
      sourceRef: { locator: "page 2", quote: "Insured to £5m" },
    });
  });

  it("scales a 0-1 confidence onto the 0-100 band and clamps the rest", () => {
    const parsed = schema.safeParse({
      has_insurance: verdict({ confidence: 0.8 }),
      has_abn: verdict({ confidence: 140 }),
    });
    expect(parsed.data?.has_insurance?.confidence).toBe(80);
    expect(parsed.data?.has_abn?.confidence).toBe(100);
  });

  it("reads a missing or null cited passage as absent rather than rejecting the document", () => {
    const parsed = schema.safeParse({
      has_insurance: verdict({ sourceRef: null }),
      has_abn: verdict({ sourceRef: undefined }),
    });

    expect(parsed.success).toBe(true);
    expect(parsed.data?.has_insurance?.sourceRef).toBeUndefined();
    expect(parsed.data?.has_abn?.sourceRef).toBeUndefined();
  });

  it("reads a cited passage with no quote as absent, since it could never be checked", () => {
    const parsed = schema.safeParse({
      has_insurance: verdict({ sourceRef: { locator: "page 2" } }),
      has_abn: verdict(),
    });
    expect(parsed.data?.has_insurance?.sourceRef).toBeUndefined();
  });
});
