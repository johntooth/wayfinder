import type { Case, NewCase } from "../entities/case";
import type { Result } from "../result";

export interface ICaseRepository {
  create(input: NewCase): Promise<Result<Case>>;
  findById(id: string): Promise<Result<Case | null>>;
  // Runs `action` while holding the case's row lock, so two arrivals for one case
  // are served one after the other and the second sees what the first created
  // (ADR-076 §2). The action's own writes commit before the lock is released.
  withLock<Value>(caseId: string, action: () => Promise<Result<Value>>): Promise<Result<Value>>;
}
