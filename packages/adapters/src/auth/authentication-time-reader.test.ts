import { describe, expect, it } from "vitest";
import { PgDialect } from "drizzle-orm/pg-core";
import { buildAuthenticationTimeQuery, readAuthenticationTime } from "./authentication-time-reader";

describe("buildAuthenticationTimeQuery", () => {
  it("reads the sign-in time of exactly one session by its id, not its token", () => {
    const { sql, params } = new PgDialect().sqlToQuery(buildAuthenticationTimeQuery("session-7"));
    const text = sql.toLowerCase();

    expect(text).toContain("core_sessions");
    expect(text).toContain('"created_at"');
    expect(text).toContain('"id" = $');
    expect(text).toContain("limit 1");
    expect(params).toEqual(["session-7"]);
  });
});

describe("readAuthenticationTime", () => {
  it("reads the session's creation as the moment the person signed in", async () => {
    const issued = new Date("2026-12-17T09:00:00Z");
    const database = { execute: async () => [{ created_at: issued.toISOString() }] };

    const result = await readAuthenticationTime(database as never, "session-7");

    expect(result.data).toEqual(issued);
  });

  it("answers null for a session that does not exist", async () => {
    const database = { execute: async () => [] };

    expect((await readAuthenticationTime(database as never, "gone")).data).toBeNull();
  });

  it("reports a database failure rather than guessing a time", async () => {
    const database = {
      execute: async () => {
        throw new Error("down");
      },
    };

    expect((await readAuthenticationTime(database as never, "session-7")).error?.code).toBe("INFRA_FAILURE");
  });
});
