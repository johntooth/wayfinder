import { describe, expect, it } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import { buildProtectedLineageSessionsStatement } from "./drizzle-decision-lineage-repository";

const text = () => new PgDialect().sqlToQuery(buildProtectedLineageSessionsStatement()).sql.toLowerCase();

describe("buildProtectedLineageSessionsStatement", () => {
  it("reads the session ids a decided approval's frozen lineage names", () => {
    expect(text()).toContain("from app_session_approvals");
    expect(text()).toContain("record_snapshot->'lineage'->'sessions'");
    expect(text()).toContain("distinct");
  });

  it("only looks at decided approvals", () => {
    expect(text()).toContain("status <> 'pending'");
  });

  it("does not fail on a record whose lineage is not an array", () => {
    expect(text()).toContain("jsonb_typeof(");
    expect(text()).toContain("'[]'::jsonb");
  });
});
