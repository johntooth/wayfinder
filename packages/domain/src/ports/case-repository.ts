import type { Case, NewCase } from "../entities/case";
import type { Result } from "../result";

export interface ICaseRepository {
  create(input: NewCase): Promise<Result<Case>>;
  findById(id: string): Promise<Result<Case | null>>;
}
