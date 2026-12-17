import { describe, expect, it } from "vitest";
import { receiptMatches, type StageReceipt, type StageReceiptKey } from "./stage-receipt";

const key: StageReceiptKey = {
  sourceSha256: "aaa",
  stage: "extract",
  stageConfigDigest: "cfg-1",
  model: "model-a",
};

const receipt = (overrides: Partial<StageReceipt> = {}): StageReceipt => ({
  id: "receipt-1",
  runId: "run-1",
  documentId: "doc-1",
  outputDigest: "out",
  createdAt: new Date("2026-12-17T00:00:00Z"),
  ...key,
  ...overrides,
});

describe("receiptMatches", () => {
  it("matches when document hash, stage, config digest and model all agree", () => {
    expect(receiptMatches(receipt(), key)).toBe(true);
  });

  it.each([
    ["document content", { sourceSha256: "bbb" }],
    ["stage", { stage: "adjudicate" as const }],
    ["stage config", { stageConfigDigest: "cfg-2" }],
    ["model", { model: "model-b" }],
  ])("does not match when the %s differs", (_label, change) => {
    expect(receiptMatches(receipt(change), key)).toBe(false);
  });
});
