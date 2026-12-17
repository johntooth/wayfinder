import { describe, expect, it, vi } from "vitest";
import { ok } from "@wayfinder/domain";
import type {
  Flow,
  IFlowEdgeRepository,
  IFlowNodeRepository,
  IFlowRepository,
  IFlowVersionRepository,
  ISessionMessageRepository,
  ISessionRepository,
  Session,
} from "@wayfinder/domain";
import { GetSessionForTurn } from "./get-session-for-turn";

const session = (): Session =>
  ({
    id: "session-1",
    flowId: "flow-1",
    userId: "user-1",
    status: "active",
    title: null,
    currentNodeId: "node-1",
    flowVersionId: "version-4",
    graphCheckpoint: null,
    pendingExecutions: {},
    createdAt: new Date("2026-01-01T00:00:00Z"),
    updatedAt: new Date("2026-02-01T00:00:00Z"),
  }) as Session;

const build = (snapshot: unknown) =>
  new GetSessionForTurn(
    { findById: vi.fn().mockResolvedValue(ok(session())) } as unknown as ISessionRepository,
    {
      latestBySession: vi.fn().mockResolvedValue(ok([])),
      aggregateGatheredContext: vi.fn().mockResolvedValue(ok([])),
      listStepAssistantMessages: vi.fn().mockResolvedValue(ok([])),
    } as unknown as ISessionMessageRepository,
    { findById: vi.fn().mockResolvedValue(ok({ id: "flow-1", name: "Flow" } as Flow)) } as unknown as IFlowRepository,
    { listByFlow: vi.fn().mockResolvedValue(ok([])) } as unknown as IFlowNodeRepository,
    { listByFlow: vi.fn().mockResolvedValue(ok([])) } as unknown as IFlowEdgeRepository,
    {
      getById: vi
        .fn()
        .mockResolvedValue(ok({ id: "version-4", createdAt: new Date("2026-01-01"), snapshot })),
    } as unknown as IFlowVersionRepository,
  );

const readerNode = (source: unknown) => ({
  id: "node-1",
  type: "auto",
  name: "Send order",
  colour: null,
  positionX: 0,
  positionY: 0,
  config: { requestFieldValues: { total: source } },
});

describe("GetSessionForTurn — reference issues", () => {
  it("reports an unresolved reference on the pinned version and still returns the turn", async () => {
    const result = await build({
      flow: { name: "Flow", triggerInputs: [] },
      nodes: [readerNode({ kind: "step_field", nodeId: "ghost", fieldKey: "x" })],
      edges: [],
    }).execute("session-1", { messagesTailN: 20 });

    expect(result.error).toBeUndefined();
    expect(result.data?.referenceIssues).toEqual([
      expect.objectContaining({ code: "input_missing", nodeId: "node-1" }),
    ]);
  });

  it("reports nothing when the pinned version's references resolve", async () => {
    const result = await build({
      flow: { name: "Flow", triggerInputs: [{ key: "claim", label: "Claim", type: "text", required: true }] },
      nodes: [readerNode({ kind: "trigger_input", inputKey: "claim" })],
      edges: [],
    }).execute("session-1", { messagesTailN: 20 });

    expect(result.data?.referenceIssues).toEqual([]);
  });
});
