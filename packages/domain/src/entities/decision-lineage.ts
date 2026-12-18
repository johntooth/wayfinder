import type { InjectedDocumentRecord, RetrievedChunkRecord } from "./session-message";
import type { SessionHandoff } from "./session-handoff";

// What a frozen approval record says about everything that fed the decision
// (ADR-077 §1). Built once, at decision time, and never recomputed: the record
// is evidence, so later edits to the case must not change it.

export const UNHASHED = "unhashed";

export interface LineageSession {
  id: string;
  flowId: string;
  flowName: string;
  flowVersionId: string;
  assigneeUserId: string | null;
  outcome: string;
}

export interface LineageApproval {
  id: string;
  sessionId: string;
  nodeId: string;
  decision: string;
  decidedByUserId: string | null;
  decidedAt: string | null;
  signatureMethod: string | null;
}

export interface LineageHandoff {
  id: string;
  fromSessionId: string;
  fromNodeId: string;
  toSessionId: string;
  inputsSha256: string;
  resultSha256: string | null;
  carriedDocuments: SessionHandoff["carriedDocuments"];
  // True for a contribution a change request replaced; kept because the
  // decision may have rested on it (ADR-076 §6).
  superseded: boolean;
}

export interface LineageDocumentSource {
  sessionId: string;
  stepNodeId: string | null;
  filename: string;
  sha256: string | null;
}

export interface LineageDocument {
  sessionId: string;
  stepNodeId: string | null;
  kind: "upload" | "generated";
  filename: string;
  sha256: string;
}

export interface LineageAnalyseRun {
  id: string;
  sessionId: string;
  nodeId: string;
  model: string | null;
}

export interface LineageContextDocument {
  id: string;
  filename: string;
  sha256: string | null;
}

export interface SessionKnowledgeUse {
  sessionId: string;
  contextDocs: LineageContextDocument[];
  chunks: RetrievedChunkRecord[];
  injected: InjectedDocumentRecord[];
}

export interface LineageChunk {
  chunkId: string;
  chunkVersion: number;
  source: string;
  sourceType: RetrievedChunkRecord["sourceType"];
  sessionIds: string[];
}

export interface DecisionLineage {
  decidingSessionId: string;
  decidedAt: string;
  sessions: LineageSession[];
  approvals: LineageApproval[];
  handoffs: LineageHandoff[];
  documents: LineageDocument[];
  analyseRuns: LineageAnalyseRun[];
  knowledge: {
    documents: LineageContextDocument[];
    chunks: LineageChunk[];
    injected: InjectedDocumentRecord[];
  };
}

export interface BuildDecisionLineageInput {
  decidingSessionId: string;
  decidedAt: string;
  sessions: LineageSession[];
  handoffs: SessionHandoff[];
  approvals: LineageApproval[];
  uploads: Array<LineageDocumentSource & { id: string }>;
  generatedDocuments: LineageDocumentSource[];
  analyseRuns: LineageAnalyseRun[];
  knowledge: SessionKnowledgeUse[];
}

const reachedItsTarget = (handoff: SessionHandoff): boolean =>
  handoff.toSessionId !== null && handoff.status !== "failed";

// The deciding session first, then each session upstream of it, nearest first.
// Siblings that share only a case with the deciding session do not appear.
export const contributingSessionIds = (decidingSessionId: string, handoffs: readonly SessionHandoff[]): string[] => {
  const visited = [decidingSessionId];
  const queue = [decidingSessionId];
  while (queue.length > 0) {
    const current = queue.shift() as string;
    for (const handoff of handoffs) {
      if (!reachedItsTarget(handoff) || handoff.toSessionId !== current) continue;
      if (visited.includes(handoff.fromSessionId)) continue;
      visited.push(handoff.fromSessionId);
      queue.push(handoff.fromSessionId);
    }
  }
  return visited;
};

const hashOrUnhashed = (sha256: string | null): string => sha256 ?? UNHASHED;

const appendUnique = <Item>(items: Item[], candidate: Item, sameAs: (existing: Item) => boolean): void => {
  if (items.some(sameAs)) return;
  items.push(candidate);
};

const collectKnowledge = (
  knowledge: readonly SessionKnowledgeUse[],
  contributing: ReadonlySet<string>,
): DecisionLineage["knowledge"] => {
  const documents: LineageContextDocument[] = [];
  const chunks: LineageChunk[] = [];
  const injected: InjectedDocumentRecord[] = [];

  for (const use of knowledge) {
    if (!contributing.has(use.sessionId)) continue;
    for (const document of use.contextDocs) {
      appendUnique(
        documents,
        { id: document.id, filename: document.filename, sha256: hashOrUnhashed(document.sha256) },
        (existing) => existing.id === document.id,
      );
    }
    for (const chunk of use.chunks) {
      const existing = chunks.find(
        (candidate) => candidate.chunkId === chunk.chunkId && candidate.chunkVersion === chunk.chunkVersion,
      );
      if (existing) {
        if (!existing.sessionIds.includes(use.sessionId)) existing.sessionIds.push(use.sessionId);
        continue;
      }
      chunks.push({
        chunkId: chunk.chunkId,
        chunkVersion: chunk.chunkVersion,
        source: chunk.source,
        sourceType: chunk.sourceType,
        sessionIds: [use.sessionId],
      });
    }
    for (const document of use.injected) {
      appendUnique(injected, { ...document }, (existing) => existing.kind === document.kind && existing.id === document.id);
    }
  }

  return { documents, chunks, injected };
};

// Null when no handoff fed the deciding session: a decision in a lone session
// has nothing to trace beyond its own record.
export const buildDecisionLineage = (input: BuildDecisionLineageInput): DecisionLineage | null => {
  const sessionIds = contributingSessionIds(input.decidingSessionId, input.handoffs);
  if (sessionIds.length === 1) return null;
  const contributing = new Set(sessionIds);

  const sessions = sessionIds.flatMap((sessionId) => input.sessions.filter((session) => session.id === sessionId));

  const handoffs: LineageHandoff[] = input.handoffs
    .filter(
      (handoff) =>
        reachedItsTarget(handoff) &&
        contributing.has(handoff.fromSessionId) &&
        contributing.has(handoff.toSessionId as string),
    )
    .map((handoff) => ({
      id: handoff.id,
      fromSessionId: handoff.fromSessionId,
      fromNodeId: handoff.fromNodeId,
      toSessionId: handoff.toSessionId as string,
      inputsSha256: handoff.inputsSha256,
      resultSha256: handoff.resultSha256,
      carriedDocuments: handoff.carriedDocuments,
      superseded: handoff.status === "superseded",
    }));

  const documents: LineageDocument[] = [
    ...input.uploads
      .filter((upload) => contributing.has(upload.sessionId))
      .map((upload) => toLineageDocument(upload, "upload")),
    ...input.generatedDocuments
      .filter((document) => contributing.has(document.sessionId))
      .map((document) => toLineageDocument(document, "generated")),
  ];

  return {
    decidingSessionId: input.decidingSessionId,
    decidedAt: input.decidedAt,
    sessions,
    approvals: input.approvals.filter((approval) => contributing.has(approval.sessionId)),
    handoffs,
    documents,
    analyseRuns: input.analyseRuns.filter((run) => contributing.has(run.sessionId)),
    knowledge: collectKnowledge(input.knowledge, contributing),
  };
};

const toLineageDocument = (source: LineageDocumentSource, kind: LineageDocument["kind"]): LineageDocument => ({
  sessionId: source.sessionId,
  stepNodeId: source.stepNodeId,
  kind,
  filename: source.filename,
  sha256: hashOrUnhashed(source.sha256),
});

// The sessions a frozen record's lineage names; empty for a record without one.
export const lineageSessionIdsOf = (record: unknown): string[] => {
  if (typeof record !== "object" || record === null) return [];
  const lineage = (record as { lineage?: { sessions?: unknown } }).lineage;
  if (!lineage || !Array.isArray(lineage.sessions)) return [];
  return lineage.sessions.flatMap((entry) =>
    typeof entry === "object" && entry !== null && typeof (entry as { id?: unknown }).id === "string"
      ? [(entry as { id: string }).id]
      : [],
  );
};
