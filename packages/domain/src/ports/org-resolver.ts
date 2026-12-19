import type { Result } from "../result";
import type { OrgBinding } from "../entities/org-binding";

// Maps a request host to the org it belongs to (ADR-080 §1).
export interface IOrgResolver {
  // NOT_FOUND when no org is registered for the host.
  resolve(host: string): Promise<Result<OrgBinding>>;
}
