import {
  buildDecisionLineage,
  contributingSessionIds,
  err,
  ok,
  type Approval,
  type DecisionLineage,
  type IApprovalRepository,
  type IExtractionRunRepository,
  type IFlowVersionRepository,
  type ISessionHandoffRepository,
  type ISessionMessageRepository,
  type ISessionRepository,
  type ISessionUploadRepository,
  type LineageAnalyseRun,
  type LineageApproval,
  type LineageDocumentSource,
  type LineageSession,
  type Result,
  type SessionKnowledgeUse,
  type SessionMessage,
  type SessionUpload,
} from "@wayfinder/domain";
import { DRAWN_SIGNATURE_PATH_KEY, SIGNATURE_FIELD_KEY } from "./approval-record-keys";

// How a decision was signed, for the lineage and nothing else: a certificate or
// off-system signature on the approval, else the drawn signature or attestation
// frozen into its record, else none.
export const signatureMethodOf = (approval: Pick<Approval, "digitalSignature" | "recordSnapshot">): string | null => {
  if (approval.digitalSignature?.method) return approval.digitalSignature.method;
  const record = approval.recordSnapshot;
  if (record?.[DRAWN_SIGNATURE_PATH_KEY]) return "drawn";
  if (record?.[SIGNATURE_FIELD_KEY]) return "attestation";
  return null;
};

export interface LoadDecisionLineageDeps {
  sessions: Pick<ISessionRepository, "findById">;
  handoffs: Pick<ISessionHandoffRepository, "listForSession" | "listByCase">;
  approvals: Pick<IApprovalRepository, "listBySession">;
  sessionUploads: Pick<ISessionUploadRepository, "listBySession">;
  sessionMessages: Pick<ISessionMessageRepository, "listBySession">;
  flowVersions: Pick<IFlowVersionRepository, "getById">;
  extractionRuns: Pick<IExtractionRunRepository, "findSessionRun">;
}

// The approval being decided. It is still pending in the repository when its
// record is built, so the caller states what it is about to become.
export interface DecidingApproval {
  approval: Pick<Approval, "id" | "sessionId" | "nodeId">;
  decision: string;
  decidedByUserId: string | null;
  decidedAt: Date;
  signatureMethod: string | null;
}

interface SessionEvidence {
  session: LineageSession;
  approvals: LineageApproval[];
  uploads: Array<LineageDocumentSource & { id: string }>;
  generatedDocuments: LineageDocumentSource[];
  analyseRuns: LineageAnalyseRun[];
  knowledge: SessionKnowledgeUse;
}

// Gathers what fed a decision across the handoffs that led to it, once, at
// decision time (ADR-077 §1). Every read must succeed: a lineage frozen with a
// session missing would look complete and be wrong.
export class LoadDecisionLineage {
  constructor(private readonly dependencies: LoadDecisionLineageDeps) {}

  async execute(deciding: DecidingApproval): Promise<Result<DecisionLineage | null>> {
    const { handoffs } = this.dependencies;
    const decidingSessionId = deciding.approval.sessionId;

    const own = await handoffs.listForSession(decidingSessionId);
    if (own.error) return err(own.error);
    const received = own.data.find((entry) => entry.toSessionId === decidingSessionId);
    if (!received) return ok(null);

    const caseHandoffs = await handoffs.listByCase(received.caseId);
    if (caseHandoffs.error) return err(caseHandoffs.error);

    const sessionIds = contributingSessionIds(decidingSessionId, caseHandoffs.data);
    const evidence: SessionEvidence[] = [];
    for (const sessionId of sessionIds) {
      const loaded = await this.loadSession(sessionId, deciding);
      if (loaded.error) return err(loaded.error);
      evidence.push(loaded.data);
    }

    return ok(
      buildDecisionLineage({
        decidingSessionId,
        decidedAt: deciding.decidedAt.toISOString(),
        sessions: evidence.map((entry) => entry.session),
        handoffs: caseHandoffs.data,
        approvals: evidence.flatMap((entry) => entry.approvals),
        uploads: evidence.flatMap((entry) => entry.uploads),
        generatedDocuments: evidence.flatMap((entry) => entry.generatedDocuments),
        analyseRuns: evidence.flatMap((entry) => entry.analyseRuns),
        knowledge: evidence.map((entry) => entry.knowledge),
      }),
    );
  }

  private async loadSession(sessionId: string, deciding: DecidingApproval): Promise<Result<SessionEvidence>> {
    const { sessions, approvals, sessionUploads, sessionMessages, flowVersions } = this.dependencies;

    const found = await sessions.findById(sessionId);
    if (found.error) return err(found.error);
    const session = found.data;
    if (!session) return err({ code: "NOT_FOUND", message: `Session ${sessionId} not found.` });

    const [decidedApprovals, uploads, messages, version] = await Promise.all([
      approvals.listBySession(sessionId),
      sessionUploads.listBySession(sessionId),
      sessionMessages.listBySession(sessionId),
      session.flowVersionId ? flowVersions.getById(session.flowVersionId) : Promise.resolve(ok(null)),
    ]);
    if (decidedApprovals.error) return err(decidedApprovals.error);
    if (uploads.error) return err(uploads.error);
    if (messages.error) return err(messages.error);
    if (version.error) return err(version.error);

    const snapshot = version.data?.snapshot;
    const analyseRuns = await this.loadAnalyseRuns(sessionId, snapshot?.nodes ?? []);
    if (analyseRuns.error) return err(analyseRuns.error);

    return ok({
      session: {
        id: session.id,
        flowId: session.flowId,
        flowName: snapshot?.flow.name ?? "",
        flowVersionId: session.flowVersionId ?? "",
        assigneeUserId: session.userId,
        outcome: session.status,
      },
      approvals: this.approvalEntries(sessionId, decidedApprovals.data, deciding),
      uploads: this.uploadEntries(uploads.data, messages.data),
      generatedDocuments: messages.data.flatMap((entry) =>
        entry.document
          ? [{ sessionId, stepNodeId: entry.stepNodeId, filename: entry.document.filename, sha256: entry.document.sha256 ?? null }]
          : [],
      ),
      analyseRuns: analyseRuns.data,
      knowledge: {
        sessionId,
        contextDocs: (snapshot?.flow.contextDocs ?? []).map((doc) => ({
          id: doc.id,
          filename: doc.filename,
          sha256: doc.sha256 ?? null,
        })),
        chunks: messages.data.flatMap((entry) => entry.aiPayload?.retrievedChunks ?? []),
        injected: messages.data.flatMap((entry) => entry.aiPayload?.injectedDocuments ?? []),
      },
    });
  }

  private approvalEntries(sessionId: string, rows: Approval[], deciding: DecidingApproval): LineageApproval[] {
    const entries: LineageApproval[] = rows
      .filter((row) => row.status !== "pending" && row.id !== deciding.approval.id)
      .map((row) => ({
        id: row.id,
        sessionId,
        nodeId: row.nodeId,
        decision: row.status,
        decidedByUserId: row.decidedByUserId,
        decidedAt: row.decidedAt?.toISOString() ?? null,
        signatureMethod: signatureMethodOf(row),
      }));
    if (deciding.approval.sessionId !== sessionId) return entries;
    return [
      {
        id: deciding.approval.id,
        sessionId,
        nodeId: deciding.approval.nodeId,
        decision: deciding.decision,
        decidedByUserId: deciding.decidedByUserId,
        decidedAt: deciding.decidedAt.toISOString(),
        signatureMethod: deciding.signatureMethod,
      },
      ...entries,
    ];
  }

  private uploadEntries(
    uploads: SessionUpload[],
    messages: SessionMessage[],
  ): Array<LineageDocumentSource & { id: string }> {
    const stepByMessage = new Map(messages.map((entry) => [entry.id, entry.stepNodeId]));
    return uploads.map((upload) => ({
      id: upload.id,
      sessionId: upload.sessionId,
      stepNodeId: (upload.messageId && stepByMessage.get(upload.messageId)) || null,
      filename: upload.filename,
      sha256: upload.sha256,
    }));
  }

  private async loadAnalyseRuns(
    sessionId: string,
    nodes: Array<{ id: string; type: string }>,
  ): Promise<Result<LineageAnalyseRun[]>> {
    const runs: LineageAnalyseRun[] = [];
    for (const node of nodes.filter((entry) => entry.type === "analyse")) {
      const run = await this.dependencies.extractionRuns.findSessionRun(sessionId, node.id);
      if (run.error) return err(run.error);
      if (!run.data) continue;
      runs.push({ id: run.data.id, sessionId, nodeId: node.id, model: run.data.modelStamp?.model ?? null });
    }
    return ok(runs);
  }
}
