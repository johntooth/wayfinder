import type { Result } from "../result";

// When the person behind an authenticated session actually signed in (ADR-078
// §4). Separate from "last active": activity keeps a session alive, but only a
// sign-in proves who is at the keyboard now.
export interface IAuthenticationTimeReader {
  // Null when the session is unknown or has no recorded sign-in time; callers
  // treat that as not recent rather than guessing.
  authenticatedAt(authSessionId: string): Promise<Result<Date | null>>;
}
