import type { Finding, NewFinding } from "../entities/finding";
import type { Result } from "../result";

export interface IFindingRepository {
  // Replaces the run's findings with exactly these, so a stage run again leaves
  // one set rather than two.
  replaceForRun(runId: string, findings: NewFinding[]): Promise<Result<Finding[]>>;
  listByRun(runId: string): Promise<Result<Finding[]>>;
}
