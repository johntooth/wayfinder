import { describe, expect, it } from "vitest";
import {
  ok,
  type IAuditLogger,
  type ISessionMessageRepository,
  type NewAuditLog,
  type NewSessionMessage,
  type ReferenceIssue,
  type SessionMessage,
} from "@wayfinder/domain";
import { SessionReferenceReporter } from "./session-reference-reporter";

const makeMessages = (): ISessionMessageRepository & { created: NewSessionMessage[] } => {
  const created: NewSessionMessage[] = [];
  return {
    created,
    create: async (input: NewSessionMessage) => {
      created.push(input);
      return ok({ ...input, id: `m${created.length}`, createdAt: new Date() } as SessionMessage);
    },
    latestBySession: async () =>
      ok(created.map((input, index) => ({ ...input, id: `m${index}`, createdAt: new Date() }) as SessionMessage)),
  } as unknown as ISessionMessageRepository & { created: NewSessionMessage[] };
};

const makeAudit = (): IAuditLogger & { entries: NewAuditLog[] } => {
  const entries: NewAuditLog[] = [];
  return {
    entries,
    log: async (payload) => {
      entries.push(payload);
      return ok(true as const);
    },
  };
};

const issue: ReferenceIssue = {
  code: "input_missing",
  nodeId: "node-1",
  nodeName: "Send to vendor",
  location: "vendor",
  message: 'reads "vendor" from Intake, which does not produce it',
};

describe("SessionReferenceReporter.recordUnresolved", () => {
  it("writes a system message carrying the misses and one audit event", async () => {
    const messages = makeMessages();
    const audit = makeAudit();
    const reporter = new SessionReferenceReporter(messages, audit);

    await reporter.recordUnresolved({
      sessionId: "s1",
      flowId: "f1",
      node: { id: "node-1", name: "Send to vendor" },
      actorId: "u1",
      references: [
        { location: "vendor", source: "step_field", referencedNodeId: "x", detail: "No value." },
      ],
    });

    expect(messages.created).toHaveLength(1);
    expect(messages.created[0]).toMatchObject({
      sessionId: "s1",
      role: "system",
      stepNodeId: "node-1",
      aiPayload: { unresolvedReferences: [expect.objectContaining({ location: "vendor" })] },
    });
    expect(audit.entries).toEqual([
      expect.objectContaining({
        action: "flow.reference_unresolved",
        resourceType: "session",
        resourceId: "s1",
      }),
    ]);
  });

  it("writes nothing when nothing was missed", async () => {
    const messages = makeMessages();
    const audit = makeAudit();

    await new SessionReferenceReporter(messages, audit).recordUnresolved({
      sessionId: "s1",
      flowId: "f1",
      node: { id: "node-1", name: "Step" },
      actorId: "u1",
      references: [],
    });

    expect(messages.created).toEqual([]);
    expect(audit.entries).toEqual([]);
  });
});

describe("SessionReferenceReporter.reportLoadIssues", () => {
  it("tells a running session about issues once and records the audit event", async () => {
    const messages = makeMessages();
    const audit = makeAudit();
    const reporter = new SessionReferenceReporter(messages, audit);

    await reporter.reportLoadIssues({ sessionId: "s1", flowId: "f1", actorId: "u1", issues: [issue] });
    await reporter.reportLoadIssues({ sessionId: "s1", flowId: "f1", actorId: "u1", issues: [issue] });

    expect(messages.created).toHaveLength(1);
    expect(messages.created[0]!.content).toContain("Send to vendor");
    expect(messages.created[0]!.aiPayload).toMatchObject({ referenceIssues: [issue] });
    expect(audit.entries).toHaveLength(1);
    expect(audit.entries[0]!.metadata).toMatchObject({ issues: [expect.objectContaining({ code: "input_missing" })] });
  });

  it("announces again when the issues change", async () => {
    const messages = makeMessages();
    const reporter = new SessionReferenceReporter(messages, makeAudit());

    await reporter.reportLoadIssues({ sessionId: "s1", flowId: "f1", actorId: "u1", issues: [issue] });
    await reporter.reportLoadIssues({
      sessionId: "s1",
      flowId: "f1",
      actorId: "u1",
      issues: [{ ...issue, code: "input_out_of_order" }],
    });

    expect(messages.created).toHaveLength(2);
  });

  it("does nothing when there are no issues", async () => {
    const messages = makeMessages();

    await new SessionReferenceReporter(messages, makeAudit()).reportLoadIssues({
      sessionId: "s1",
      flowId: "f1",
      actorId: "u1",
      issues: [],
    });

    expect(messages.created).toEqual([]);
  });
});
