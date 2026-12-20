import { cookies } from "next/headers";
import { createApiClient } from "@/trpc/server";

export interface ServerPrincipal {
  // Distinguishes "never signed in" from "session no longer resolves", which the
  // layouts send to different destinations.
  readonly hasSessionCookie: boolean;
  readonly principal: {
    readonly userId: string;
    readonly isAdmin: boolean;
    readonly impersonatorId: string | null;
  } | null;
}

/**
 * Resolves the principal for a server component or layout by asking the API,
 * which reads both cookies (ADR-059 §3b). The web tier holds no session store of
 * its own (ADR-079 §2).
 *
 * Server components resolve independently of the tRPC context, so this exists to
 * stop the call sites drifting.
 */
export const resolveServerPrincipal = async (): Promise<ServerPrincipal> => {
  const cookieStore = await cookies();
  const sessionCookie = cookieStore
    .getAll()
    .find((c) => c.name.endsWith(".session_token") || c.name === "better-auth.session_token");

  if (!sessionCookie?.value) return { hasSessionCookie: false, principal: null };

  const viewer = await createApiClient().user.viewer.query();
  if (!viewer.authenticated || viewer.userId === null) return { hasSessionCookie: true, principal: null };
  return {
    hasSessionCookie: true,
    principal: { userId: viewer.userId, isAdmin: viewer.isAdmin, impersonatorId: viewer.impersonatorId },
  };
};
