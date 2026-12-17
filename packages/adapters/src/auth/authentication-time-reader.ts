import { domainError, err, ok, type IAuthenticationTimeReader, type Result } from "@wayfinder/domain";
import { sql, type SQL } from "drizzle-orm";
import type { Database } from "../db/client";
import { core_sessions } from "../db/schema/core";

// Exported so the lookup's shape can be asserted without a database. A session
// row is written when a person signs in and not again on later activity, so its
// creation is the sign-in; a refreshed expiry or a last-active stamp does not
// move it (ADR-078 §4).
export const buildAuthenticationTimeQuery = (authSessionId: string): SQL => sql`
  SELECT ${core_sessions.created_at} FROM ${core_sessions}
  WHERE ${core_sessions.id} = ${authSessionId}
  LIMIT 1
`;

export const readAuthenticationTime = async (
  db: Database,
  authSessionId: string,
): Promise<Result<Date | null>> => {
  try {
    const rows = (await db.execute(buildAuthenticationTimeQuery(authSessionId))) as unknown as {
      created_at: string | Date;
    }[];
    return ok(rows[0] ? new Date(rows[0].created_at) : null);
  } catch (cause) {
    return err(domainError("INFRA_FAILURE", "Failed to read when the session signed in.", cause));
  }
};

export class DrizzleAuthenticationTimeReader implements IAuthenticationTimeReader {
  constructor(private readonly db: Database) {}

  authenticatedAt(authSessionId: string): Promise<Result<Date | null>> {
    return readAuthenticationTime(this.db, authSessionId);
  }
}
