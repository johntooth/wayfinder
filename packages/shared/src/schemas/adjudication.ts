import { z } from "zod";

// Models return 87.5, a 0-1 fraction, or a number just outside the band; the
// number is coerced rather than rejecting every other rule's verdict.
const toPercentConfidence = (confidence: number): number => {
  const scaled = confidence > 0 && confidence < 1 ? confidence * 100 : confidence;
  return Math.min(100, Math.max(0, Math.round(scaled)));
};

const isCompleteCitation = (value: unknown): boolean =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as { quote?: unknown }).quote === "string" &&
  (value as { quote: string }).quote.length > 0;

// One rule's judgement of one document. The verdict is kept as the text the model
// returned and parsed by the domain, which owns what a verdict is. The passage is
// optional by design: a model that cannot point at one must still return the
// rule, and the missing citation is then labelled rather than invented.
export const adjudicationVerdictSchema = z.object({
  verdict: z.string().describe('One of "pass", "fail", "partial" or "na" (the rule does not apply to this document).'),
  confidence: z
    .number()
    .transform(toPercentConfidence)
    .describe("Confidence 0-100 that this verdict is correct and grounded in the document."),
  rationale: z.string().describe("Brief justification of the verdict, citing what the document does or does not say."),
  sourceRef: z
    .preprocess(
      (value) => (value === null || (value !== undefined && !isCompleteCitation(value)) ? undefined : value),
      z
        .object({
          locator: z
            .string()
            .describe("Where inside the document the passage sits — a page number, a section heading, a table cell or a line."),
          quote: z
            .string()
            .describe(
              "The exact characters copied from the document, reproduced byte for byte, that the verdict rests on. Never paraphrase.",
            ),
        })
        .optional(),
    )
    .describe("The passage the verdict rests on. Omit it when no passage supports the verdict; never invent one."),
});

export type AdjudicationVerdictData = z.infer<typeof adjudicationVerdictSchema>;

// A record keyed by rule id with every key required, which forces a verdict for
// each rule rather than letting the model drop the ones it is unsure of.
export const buildAdjudicationResultSchema = (
  ruleIds: string[],
): z.ZodType<Record<string, AdjudicationVerdictData>> =>
  z.object(Object.fromEntries(ruleIds.map((id) => [id, adjudicationVerdictSchema]))) as z.ZodType<
    Record<string, AdjudicationVerdictData>
  >;
