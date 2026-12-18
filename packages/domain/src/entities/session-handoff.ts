// How the source session treats the handoff: `continue` carries on at once,
// `wait` parks until the target reports a result (joins).
export type HandoffMode = "continue" | "wait";

// One upload copied into the target session by a handoff (ADR-077 §3). The hash
// is the copy's; it equals the source's whenever the source had one.
export interface CarriedDocumentRecord {
  fromUploadId: string;
  toUploadId: string;
  filename: string;
  sha256: string | null;
}

export type HandoffStatus = "created" | "delivered" | "completed" | "failed" | "superseded";

// One edge of a case's lineage (ADR-075 §4): a source session handing work to a
// target flow. A table rather than a parent column on the session, because
// fan-in gives a session several sources.
export interface SessionHandoff {
  id: string;
  caseId: string;
  fromSessionId: string;
  fromNodeId: string;
  // Null until the target session exists; a handoff that fails to start stays null.
  toSessionId: string | null;
  toFlowId: string;
  toFlowVersionId: string | null;
  // The contribution slot this handoff fills; null until joins exist.
  slot: string | null;
  mode: HandoffMode;
  inputs: Record<string, unknown>;
  inputsSha256: string;
  status: HandoffStatus;
  result: Record<string, unknown> | null;
  resultSha256: string | null;
  // The uploads this handoff copied into the target session; empty when it
  // carried none.
  carriedDocuments: CarriedDocumentRecord[];
  createdAt: Date;
  updatedAt: Date;
}

export interface NewSessionHandoff {
  // Supplied so the target session can name it as its trigger source before the
  // row exists in a state that says the session was started.
  id: string;
  caseId: string;
  fromSessionId: string;
  fromNodeId: string;
  toFlowId: string;
  toFlowVersionId: string | null;
  slot?: string | null;
  mode: HandoffMode;
  inputs: Record<string, unknown>;
  inputsSha256: string;
}

export interface SessionHandoffUpdate {
  toSessionId?: string | null;
  status?: HandoffStatus;
  carriedDocuments?: CarriedDocumentRecord[];
  // The outcome the contribution reported, and its hash (ADR-076 §4).
  result?: Record<string, unknown> | null;
  resultSha256?: string | null;
}

// The audit actions a handoff writes (ADR-075 §7).
export const HANDOFF_AUDIT_ACTIONS = {
  created: "handoff.created",
  delivered: "handoff.delivered",
  failed: "handoff.failed",
  // A handoff across organisations that was turned away before any row existed.
  refused: "handoff.refused",
} as const;

// JSON with object keys sorted at every depth, so the same inputs always hash to
// the same digest whatever order they were built in.
export const canonicalJson = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([first], [second]) => (first < second ? -1 : first > second ? 1 : 0));
    return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
};
