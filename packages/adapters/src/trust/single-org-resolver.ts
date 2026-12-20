import { ok, type IOrgResolver, type OrgBinding, type Result } from "@wayfinder/domain";

// Single-org mode: with no org registry configured, every host is the one org
// served from `DATABASE_URL`, exactly as before the split (ADR-080).
export class SingleOrgResolver implements IOrgResolver {
  constructor(private readonly binding: OrgBinding) {}

  async resolve(_host: string): Promise<Result<OrgBinding>> {
    return ok(this.binding);
  }
}
