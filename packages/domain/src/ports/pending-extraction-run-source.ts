import type { Result } from "../result";

// One step waiting on an analyse run (ADR-072 §1).
export interface PendingExtractionRun {
  sessionId: string;
  correlationId: string;
  nodeId: string;
  runId: string;
}

export interface PendingExtractionRunSource {
  // Up to `limit` waiting runs, oldest session activity first.
  listPendingExtractionRuns(limit: number): Promise<Result<PendingExtractionRun[]>>;
}
