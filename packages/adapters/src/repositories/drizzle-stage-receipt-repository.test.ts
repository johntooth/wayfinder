import { describe, expect, it } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import { buildFindMatchingQuery } from "./drizzle-stage-receipt-repository";

const key = {
  sourceSha256: "abc",
  stage: "extract" as const,
  stageConfigDigest: "cfg",
  model: "model-1",
};

describe("buildFindMatchingQuery", () => {
  it("matches on content hash, stage, config digest and model together", () => {
    const { sql, params } = new PgDialect().sqlToQuery(buildFindMatchingQuery(key));
    const text = sql.toLowerCase();

    expect(text).toContain("app_extraction_stage_receipts");
    expect(text).toContain('"source_sha256" = $');
    expect(text).toContain('"stage" = $');
    expect(text).toContain('"stage_config_digest" = $');
    expect(text).toContain('"model" = $');
    expect(params).toEqual(expect.arrayContaining(["abc", "extract", "cfg", "model-1"]));
  });

  it("takes the newest receipt only", () => {
    const { sql } = new PgDialect().sqlToQuery(buildFindMatchingQuery(key));
    const text = sql.toLowerCase();

    expect(text).toContain("order by");
    expect(text).toContain("desc");
    expect(text).toContain("limit");
  });
});
