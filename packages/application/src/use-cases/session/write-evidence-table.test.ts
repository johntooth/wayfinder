import { describe, expect, it, vi } from "vitest";
import { domainError, err, ok, type ExtractionRun } from "@wayfinder/domain";
import type { AnalyseResult } from "./analyse-result";
import { evidenceTableKey, WriteEvidenceTable } from "./write-evidence-table";

const run = { id: "run-1" } as ExtractionRun;

const result: AnalyseResult = {
  run: { id: "run-1", status: "running", flowVersionId: "v1", stages: [], modelStamp: null, doneCount: 1, failedCount: 0, unreadableCount: 0 },
  rules: [],
  reviewThreshold: 0.7,
  documents: [
    {
      recordId: "rec-1",
      documentId: "doc-1",
      filename: "contract.pdf",
      contribution: null,
      extracted: [],
      verdicts: [
        { ruleId: "r1", description: "Rule", severity: "low", verdict: "pass", confidence: 0.9, rationale: "", humanCorrected: false, needsReview: false },
      ],
    },
  ],
  excluded: [],
  contributions: [],
  findings: [],
};

const build = (overrides: { analyse?: unknown; write?: unknown; put?: unknown } = {}) => {
  const forRun = vi.fn().mockResolvedValue(overrides.analyse ?? ok(result));
  const write = vi.fn().mockReturnValue(overrides.write ?? ok({ bytes: Buffer.from("xlsx") }));
  const put = vi.fn().mockResolvedValue(overrides.put ?? ok(undefined));
  return { writer: new WriteEvidenceTable({ forRun }, { write }, { put } as never), forRun, write, put };
};

describe("WriteEvidenceTable", () => {
  it("stores the evidence table under the run's own key", async () => {
    const { writer, put } = build();

    const outcome = await writer.write(run);

    expect(outcome.error).toBeUndefined();
    expect(put).toHaveBeenCalledWith(
      evidenceTableKey("run-1"),
      Buffer.from("xlsx"),
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    );
  });

  it("hands the spreadsheet writer the verdict rows", async () => {
    const { writer, write } = build();

    await writer.write(run);

    const sheets = write.mock.calls[0]![0].sheets;
    expect(sheets[0].name).toBe("Evidence");
    expect(sheets[0].rows).toHaveLength(1);
  });

  it("counts the table as the summary stage's one unit of work", async () => {
    const { writer } = build();

    const counts = await writer.handle(run);

    expect(counts.data).toEqual({ done: 1, failed: 0, skipped: 0 });
  });

  it("fails the stage when the results cannot be read", async () => {
    const { writer, put } = build({ analyse: err(domainError("INFRASTRUCTURE_ERROR", "db down")) });

    const counts = await writer.handle(run);

    expect(counts.error?.message).toBe("db down");
    expect(put).not.toHaveBeenCalled();
  });

  it("fails the stage when the table cannot be stored", async () => {
    const { writer } = build({ put: err(domainError("INFRASTRUCTURE_ERROR", "bucket down")) });

    const counts = await writer.handle(run);

    expect(counts.error?.message).toBe("bucket down");
  });
});
