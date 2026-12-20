import type {
  DecisionLineage,
  LineageAnalyseRun,
  LineageApproval,
  LineageHandoff,
  LineageSession,
} from "@wayfinder/domain";

export interface HandoffPayload {
  inputs: Record<string, unknown> | null;
  result: Record<string, unknown> | null;
}

export interface LineageViewDocument {
  kind: "upload" | "generated";
  sha256: string;
  // Withheld, with the step, from a viewer who cannot open the session.
  filename: string | null;
  stepNodeId: string | null;
}

export interface LineageViewSession {
  session: LineageSession;
  access: "full" | "summary";
  // Its assignee is in a different organisation from the decision's (ADR-075 §6).
  otherOrganisation: boolean;
  approvals: LineageApproval[];
  analyseRuns: LineageAnalyseRun[];
  documents: LineageViewDocument[];
}

export interface LineageViewHandoff extends LineageHandoff {
  inputs: Record<string, unknown> | null;
  result: Record<string, unknown> | null;
}

export interface LineageView {
  decidingSessionId: string;
  decidedAt: string;
  sessions: LineageViewSession[];
  handoffs: LineageViewHandoff[];
  knowledge: DecisionLineage["knowledge"] | null;
}

interface BuildLineageViewInput {
  lineage: DecisionLineage;
  handoffPayloads: ReadonlyMap<string, HandoffPayload>;
  // The contributing sessions this viewer may open under the ordinary access rules.
  openableSessionIds: ReadonlySet<string>;
  otherOrganisationSessionIds: ReadonlySet<string>;
  // Oversight reads every session of a decision it is auditing.
  canAudit: boolean;
}

// What one viewer sees of a frozen lineage. The decision's approver may be
// nobody in the sessions upstream, so a session they cannot open shows its
// outcome and the hashes that tie the case together, and nothing it holds
// (ADR-077 §5). The hand-off payloads are shown whole: they are what the
// upstream session chose to pass on, and the approver's own decision rests on them.
export const buildLineageView = (input: BuildLineageViewInput): LineageView => {
  const { lineage, handoffPayloads, openableSessionIds, otherOrganisationSessionIds, canAudit } = input;
  const mayOpen = (sessionId: string): boolean => canAudit || openableSessionIds.has(sessionId);

  return {
    decidingSessionId: lineage.decidingSessionId,
    decidedAt: lineage.decidedAt,
    sessions: lineage.sessions.map((session) => {
      const full = mayOpen(session.id);
      return {
        session,
        access: full ? "full" : "summary",
        otherOrganisation: otherOrganisationSessionIds.has(session.id),
        approvals: full ? lineage.approvals.filter((approval) => approval.sessionId === session.id) : [],
        analyseRuns: full ? lineage.analyseRuns.filter((run) => run.sessionId === session.id) : [],
        documents: lineage.documents
          .filter((document) => document.sessionId === session.id)
          .map((document) => ({
            kind: document.kind,
            sha256: document.sha256,
            filename: full ? document.filename : null,
            stepNodeId: full ? document.stepNodeId : null,
          })),
      };
    }),
    handoffs: lineage.handoffs.map((handoff) => ({
      ...handoff,
      inputs: handoffPayloads.get(handoff.id)?.inputs ?? null,
      result: handoffPayloads.get(handoff.id)?.result ?? null,
    })),
    knowledge: mayOpen(lineage.decidingSessionId) ? lineage.knowledge : null,
  };
};
