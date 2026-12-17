import type {
  IAuditLogger,
  ISessionMessageRepository,
  ReferenceIssue,
  UnresolvedReference,
} from "@wayfinder/domain";

const RECENT_MESSAGES_CHECKED = 30;

export interface RecordUnresolvedInput {
  sessionId: string;
  flowId: string;
  node: { id: string; name: string };
  actorId: string | null;
  references: UnresolvedReference[];
}

export interface ReportLoadIssuesInput {
  sessionId: string;
  flowId: string;
  actorId: string | null;
  issues: ReferenceIssue[];
}

const sameIssues = (first: ReferenceIssue[], second: ReferenceIssue[]): boolean =>
  JSON.stringify(first) === JSON.stringify(second);

// Says out loud what ADR-071 refuses to let pass silently. Both methods are
// best effort: a failure here never costs an operator their step, because the
// session already behaves the way it did before the report existed.
export class SessionReferenceReporter {
  constructor(
    private readonly sessionMessages: ISessionMessageRepository,
    private readonly auditLogger: IAuditLogger,
  ) {}

  // A step read something that was not there and carried on with a blank.
  async recordUnresolved(input: RecordUnresolvedInput): Promise<void> {
    if (input.references.length === 0) return;

    const details = input.references.map((reference) => `${reference.location}: ${reference.detail}`);
    await this.sessionMessages.create({
      sessionId: input.sessionId,
      role: "system",
      content: `${input.node.name} read ${input.references.length === 1 ? "a value" : "values"} that could not be found and treated ${input.references.length === 1 ? "it" : "them"} as blank. ${details.join(" ")}`,
      stepNodeId: input.node.id,
      aiPayload: {
        response: "",
        rationale: "",
        stepCompleteConfidence: 0,
        contextGathered: [],
        unresolvedReferences: input.references,
      },
    });
    await this.auditLogger.log({
      actorId: input.actorId,
      action: "flow.reference_unresolved",
      resourceType: "session",
      resourceId: input.sessionId,
      metadata: { flowId: input.flowId, nodeId: input.node.id, references: input.references },
    });
  }

  // A running session's pinned version no longer passes the reference check.
  // It is told, once, and carries on (ADR-071 §2).
  async reportLoadIssues(input: ReportLoadIssuesInput): Promise<void> {
    if (input.issues.length === 0) return;

    const recent = await this.sessionMessages.latestBySession(input.sessionId, RECENT_MESSAGES_CHECKED);
    if (!recent.error) {
      const alreadyAnnounced = recent.data.some(
        (message) =>
          message.role === "system" &&
          message.aiPayload?.referenceIssues !== undefined &&
          sameIssues(message.aiPayload.referenceIssues, input.issues),
      );
      if (alreadyAnnounced) return;
    }

    const lines = input.issues.map((issue) => `${issue.nodeName} ${issue.message}.`);
    await this.sessionMessages.create({
      sessionId: input.sessionId,
      role: "system",
      content: `This flow has references that cannot be resolved. The session will continue, and the affected values will read as blank. ${lines.join(" ")}`,
      aiPayload: {
        response: "",
        rationale: "",
        stepCompleteConfidence: 0,
        contextGathered: [],
        referenceIssues: input.issues,
      },
    });
    await this.auditLogger.log({
      actorId: input.actorId,
      action: "flow.reference_unresolved",
      resourceType: "session",
      resourceId: input.sessionId,
      metadata: { flowId: input.flowId, issues: input.issues },
    });
  }
}
