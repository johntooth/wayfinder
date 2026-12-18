import { describe, expect, it } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import { buildCaseLockStatement } from "./drizzle-case-repository";
import { isUniqueViolation } from "./drizzle-session-handoff-repository";

describe("buildCaseLockStatement", () => {
  const { sql, params } = new PgDialect().sqlToQuery(buildCaseLockStatement("case-1"));

  it("locks the one case row, without taking the lock a foreign-key check on it would wait behind", () => {
    const text = sql.toLowerCase();

    expect(text).toContain('from "app_cases"');
    expect(text).toContain("for no key update");
    expect(text).not.toContain("for update");
    expect(params).toEqual(["case-1"]);
  });
});

describe("isUniqueViolation", () => {
  it("recognises the unique-violation code on the error or on its cause", () => {
    expect(isUniqueViolation({ code: "23505" })).toBe(true);
    expect(isUniqueViolation({ cause: { code: "23505" } })).toBe(true);
  });

  it("does not take any other failure for one", () => {
    expect(isUniqueViolation({ code: "23503" })).toBe(false);
    expect(isUniqueViolation(new Error("boom"))).toBe(false);
    expect(isUniqueViolation(null)).toBe(false);
  });
});
