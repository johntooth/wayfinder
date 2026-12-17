import { describe, expect, it } from "vitest";
import { ok } from "@wayfinder/domain";
import type { FlowVersion, IFlowVersionRepository, ISessionParticipantRepository, SessionParticipant } from "@wayfinder/domain";
import { SeparationOfDutiesCheck } from "./separation-of-duties-check";
import {
  InMemoryApprovals,
  InMemoryFlowEdges,
  InMemoryFlowNodes,
  InMemorySessions,
  InMemoryUsers,
  approvalNode,
  session,
  user,
} from "./__fixtures__/approval-doubles";

const participantsOf = (userIds: string[]): ISessionParticipantRepository =>
  ({
    listBySession: async () =>
      ok(userIds.map((userId): SessionParticipant => ({ id: userId, sessionId: "session-1", userId, role: "collaborator", joinedAt: new Date(), invitedBy: null, createdAt: new Date(), updatedAt: new Date() }))),
  }) as unknown as ISessionParticipantRepository;

const pinnedVersion = (rules: Record<string, unknown> | null): IFlowVersionRepository =>
  ({
    getById: async () =>
      ok({
        id: "version-1",
        createdAt: new Date(),
        snapshot: {
          flow: {},
          nodes: [
            {
              id: "node-appr",
              type: "approval",
              name: "Approve",
              colour: null,
              positionX: 0,
              positionY: 0,
              config: { approverSource: "first_level_supervisor", ...(rules ? { separationOfDuties: rules } : {}) },
            },
          ],
          edges: [],
        },
      } as unknown as FlowVersion),
  }) as unknown as IFlowVersionRepository;

const noVersions = { getById: async () => ok(null) } as unknown as IFlowVersionRepository;

const build = async (options: {
  rules?: Record<string, unknown>;
  // The rules on the version the session is pinned to; absent means the session
  // predates versioning and runs on the live rows.
  pinnedRules?: Record<string, unknown> | null;
  liveNodeDeleted?: boolean;
  mode?: "live" | "test";
  participants?: string[];
  earlier?: { nodeId: string; approverUserId: string }[];
} = {}) => {
  const nodes = new InMemoryFlowNodes();
  if (!options.liveNodeDeleted) {
    nodes.add(
      approvalNode({
        id: "node-appr",
        config: { approverSource: "first_level_supervisor", ...(options.rules ? { separationOfDuties: options.rules } : {}) },
      }),
    );
  }
  nodes.add(approvalNode({ id: "node-legal", name: "Legal review" }));
  const sessions = new InMemorySessions();
  const pinned = options.pinnedRules !== undefined;
  sessions.add(
    session({
      userId: "owner",
      ...(options.mode ? { mode: options.mode } : {}),
      ...(pinned ? { flowVersionId: "version-1" } : {}),
    }),
  );
  const users = new InMemoryUsers();
  for (const id of ["owner", "requester", "approver", "legal", "helper"]) users.add(user(id, `${id}@example.com`));
  const approvals = new InMemoryApprovals();
  for (const earlier of options.earlier ?? []) {
    const created = await approvals.create({
      sessionId: "session-1",
      flowId: "flow-1",
      nodeId: earlier.nodeId,
      requestedByUserId: "requester",
      approverSource: "first_level_supervisor",
      approverUserId: earlier.approverUserId,
    });
    await approvals.update(created.data!.id, { status: "approved", decidedByUserId: earlier.approverUserId, decidedAt: new Date() });
  }
  const graph = {
    flowVersions: pinned ? pinnedVersion(options.pinnedRules ?? null) : noVersions,
    flowNodes: nodes,
    flowEdges: new InMemoryFlowEdges(),
  };
  return new SeparationOfDutiesCheck(graph, sessions, approvals, participantsOf(options.participants ?? ["helper"]), users);
};

const input = (candidateUserId: string | null, candidateEmail: string | null = null) => ({
  sessionId: "session-1",
  flowId: "flow-1",
  nodeId: "node-appr",
  requestedByUserId: "requester",
  candidate: { userId: candidateUserId, email: candidateEmail },
});

describe("SeparationOfDutiesCheck", () => {
  it("finds nothing and looks up nothing when the step configures no rules", async () => {
    const check = await build();

    const result = await check.check(input("requester"));

    expect(result.data).toEqual({ rules: [], violations: [], skippedForTestRun: false });
  });

  it("holds a pinned session to its version's rules after the draft drops them", async () => {
    const check = await build({ pinnedRules: { notRequester: true } });

    const result = await check.check(input("requester"));

    expect(result.data!.violations.map((violation) => violation.rule)).toEqual(["notRequester"]);
  });

  it("keeps a pinned session's rules when the step is deleted from the draft", async () => {
    const check = await build({ pinnedRules: { notRequester: true }, liveNodeDeleted: true });

    const result = await check.check(input("requester"));

    expect(result.data!.violations.map((violation) => violation.rule)).toEqual(["notRequester"]);
  });

  it("does not apply rules the draft adds to a session pinned before them", async () => {
    const check = await build({ rules: { notRequester: true }, pinnedRules: null });

    const result = await check.check(input("requester"));

    expect(result.data!.violations).toEqual([]);
  });

  it("refuses the requester under notRequester", async () => {
    const check = await build({ rules: { notRequester: true } });

    const result = await check.check(input("requester"));

    expect(result.data!.rules).toEqual(["notRequester"]);
    expect(result.data!.violations.map((violation) => violation.rule)).toEqual(["notRequester"]);
  });

  it("refuses the session owner and its participants under notParticipant", async () => {
    const check = await build({ rules: { notParticipant: true } });

    expect((await check.check(input("owner"))).data!.violations).toHaveLength(1);
    expect((await check.check(input("helper"))).data!.violations).toHaveLength(1);
    expect((await check.check(input("approver"))).data!.violations).toEqual([]);
  });

  it("refuses a person who decided at a named earlier approval, naming that step", async () => {
    const check = await build({
      rules: { distinctFromNodes: ["node-legal"] },
      earlier: [{ nodeId: "node-legal", approverUserId: "legal" }],
    });

    const result = await check.check(input("legal"));

    expect(result.data!.violations).toEqual([
      { rule: "distinctFromNodes", message: 'The approver cannot also be the approver of "Legal review".' },
    ]);
  });

  it("matches an approver assigned only by email to the account that holds the address", async () => {
    const check = await build({ rules: { notRequester: true } });

    const result = await check.check(input(null, "Requester@example.com"));

    expect(result.data!.violations.map((violation) => violation.rule)).toEqual(["notRequester"]);
  });

  it("skips the rules in a test run and says so", async () => {
    const check = await build({ rules: { notRequester: true }, mode: "test" });

    const result = await check.check(input("requester"));

    expect(result.data).toEqual({ rules: ["notRequester"], violations: [], skippedForTestRun: true });
  });

  it("explains a refusal with the code and every rule broken", async () => {
    const check = await build({ rules: { notRequester: true, notParticipant: true }, participants: ["requester"] });
    const checked = await check.check(input("requester"));

    const refusal = SeparationOfDutiesCheck.refusalOf(checked.data!);

    expect(refusal!.code).toBe("SEPARATION_OF_DUTIES");
    expect(refusal!.message).toContain("cannot be the person who raised this approval");
    expect(refusal!.message).toContain("participant in, this session");
  });

  it("has no refusal when nothing is violated", async () => {
    const check = await build({ rules: { notRequester: true } });

    expect(SeparationOfDutiesCheck.refusalOf((await check.check(input("approver"))).data!)).toBeNull();
  });
});
