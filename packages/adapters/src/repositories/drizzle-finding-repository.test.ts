import { describe, expect, it } from "vitest";
import { getTableConfig } from "drizzle-orm/pg-core";
import type { NewFinding } from "@wayfinder/domain";
import { app_extraction_findings } from "../db/schema/analyse";
import { toFinding, toFindingInsert } from "./drizzle-finding-repository";

const finding: NewFinding = {
  kind: "pattern",
  statement: "3 of 5 documents fail the insurance rule.",
  recordIds: ["record-1", "record-2", "record-3"],
  evidence: [{ documentId: "d1", locator: "p2", quote: "No public liability cover." }],
  computedBasis: { measure: "rule_failures", failing: 3, analysed: 5, rule: "has_insurance" },
  coverage: { documentsAnalysed: 5, excluded: [{ documentId: "d9", filename: "d9.pdf", reason: "unreadable" }], ranAfterFailed: [] },
};

describe("app_extraction_findings", () => {
  it("is keyed to its run, removed with it, and indexed for the lookup by run", () => {
    const config = getTableConfig(app_extraction_findings);

    expect(config.name).toBe("app_extraction_findings");
    expect(config.columns.map((column) => column.name)).toEqual(
      expect.arrayContaining(["id", "run_id", "kind", "statement", "record_ids", "evidence", "computed_basis", "coverage", "created_at", "updated_at"]),
    );
    expect(config.foreignKeys[0]!.onDelete).toBe("cascade");
    expect(config.indexes.map((index) => index.config.name)).toContain("app_extraction_findings_run_id_idx");
  });
});

describe("toFindingInsert", () => {
  it("stores a finding's records, evidence, basis and coverage with the run", () => {
    expect(toFindingInsert("run-1", finding)).toEqual({
      run_id: "run-1",
      kind: "pattern",
      statement: finding.statement,
      record_ids: finding.recordIds,
      evidence: finding.evidence,
      computed_basis: finding.computedBasis,
      coverage: finding.coverage,
    });
  });
});

describe("toFinding", () => {
  it("reads a stored row back as the finding it was written from", () => {
    const created = new Date(2026, 0, 1);
    const row = { id: "f1", ...toFindingInsert("run-1", finding), created_at: created, updated_at: created };

    expect(toFinding(row as never)).toEqual({ ...finding, id: "f1", runId: "run-1", createdAt: created, updatedAt: created });
  });
});
