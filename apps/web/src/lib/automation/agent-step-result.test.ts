import { beforeEach, describe, expect, it, vi } from "vitest";

const { kickUnattendedRun, prepareConversationalStep } = vi.hoisted(() => ({
  kickUnattendedRun: vi.fn(),
  prepareConversationalStep: vi.fn(),
}));
vi.mock("./unattended-runs", () => ({ kickUnattendedRun, prepareConversationalStep }));

import { applyAgentStepResult } from "./agent-step-result";

const agentNode = {
  id: "node-agent",
  name: "Stock check",
  type: "auto",
  config: {
    executor: "a2a",
    responseFields: [
      { key: "in_stock", label: "Item is in stock", type: "yesno", optional: false, raw: "" },
      { key: "ref", label: "Reference", type: "text", optional: true, raw: "" },
    ],
  },
};
const evaluateNode = { id: "node-evaluate", name: "Evaluate", type: "conversational", config: {} };

const makeContainer = (nextNode: { id: string; type: string }, applied = { applied: true, advanced: true }) => {
  const nodes: Record<string, unknown> = { [agentNode.id]: agentNode, [evaluateNode.id]: evaluateNode, [nextNode.id]: nextNode };
  return {
    repos: {
      flowNodes: { findById: vi.fn(async (id: string) => ({ data: nodes[id] ?? null })) },
      sessions: { findById: vi.fn(async () => ({ data: { id: "sess-1", origin: "manual", currentNodeId: nextNode.id } })) },
      sessionMessages: { create: vi.fn(async (_message: Record<string, unknown>) => ({ data: { seq: 7 } })) },
    },
    services: { sessionEvents: { publish: vi.fn(async () => undefined) } },
    useCases: { applyAutoNodeResult: { execute: vi.fn(async () => ({ data: applied })) } },
  };
};

type TestContainer = ReturnType<typeof makeContainer>;
const run = (container: TestContainer, status: "completed" | "failed", data: Record<string, unknown> = {}, message?: string) =>
  applyAgentStepResult(container as never, { sessionId: "sess-1", correlationId: "corr-1", nodeId: agentNode.id, status, data, message });

describe("applyAgentStepResult", () => {
  beforeEach(() => {
    kickUnattendedRun.mockReset();
    prepareConversationalStep.mockReset();
  });

  it("records the agent's fields as gathered context, so the steps that follow can read them", async () => {
    const container = makeContainer(evaluateNode);

    await run(container, "completed", { in_stock: "No", ref: "", extra: "ignored" });

    const created = container.repos.sessionMessages.create.mock.calls[0]![0] as {
      content: string;
      aiPayload: { contextGathered: { key: string; value: string }[] };
    };
    expect(created.content).toBe("Completed agent step: Stock check.");
    expect(created.aiPayload.contextGathered).toEqual([{ key: "Stock check: Item is in stock", value: "No" }]);
    expect(container.services.sessionEvents.publish).toHaveBeenCalledWith("sess-1", { type: "message.created", seq: 7 });
  });

  it("opens a conversational next step and hands a step the driver runs to the driver", async () => {
    await run(makeContainer(evaluateNode), "completed", { in_stock: "Yes" });
    expect(prepareConversationalStep).toHaveBeenCalledTimes(1);
    expect(kickUnattendedRun).not.toHaveBeenCalled();

    await run(makeContainer({ id: "node-task", type: "ai_task" }), "completed", { in_stock: "Yes" });
    expect(kickUnattendedRun).toHaveBeenCalledWith(expect.anything(), { sessionId: "sess-1" });
  });

  it("reports a failure in the chat without context and without moving on", async () => {
    const container = makeContainer(evaluateNode, { applied: true, advanced: false });

    await run(container, "failed", {}, "The agent did not finish before the step's deadline.");

    const created = container.repos.sessionMessages.create.mock.calls[0]![0] as { content: string; aiPayload: unknown };
    expect(created.content).toContain("could not finish: The agent did not finish before the step's deadline.");
    expect(created.aiPayload).toBeNull();
    expect(prepareConversationalStep).not.toHaveBeenCalled();
  });

  it("puts what the agent was sent on its outcome message, a failure included, for the result card", async () => {
    const request = { respondent_reg: "67 890 123 456" };
    const completed = makeContainer(evaluateNode, { applied: true, advanced: true, request } as never);
    await run(completed, "completed", { in_stock: "No" });
    const done = completed.repos.sessionMessages.create.mock.calls[0]![0] as { aiPayload: { stepRequest: unknown; contextGathered: unknown[] } };
    expect(done.aiPayload.stepRequest).toEqual(request);
    expect(done.aiPayload.contextGathered).toHaveLength(1);

    const failed = makeContainer(evaluateNode, { applied: true, advanced: false, request } as never);
    await run(failed, "failed", {}, "timeout");
    const refused = failed.repos.sessionMessages.create.mock.calls[0]![0] as { aiPayload: { stepRequest: unknown; contextGathered: unknown[] } };
    expect(refused.aiPayload).toMatchObject({ stepRequest: request, contextGathered: [] });
  });

  it("does nothing more for a stale or repeated result", async () => {
    const container = makeContainer(evaluateNode, { applied: false, advanced: false });

    expect(await run(container, "completed", { in_stock: "Yes" })).toEqual({ applied: false, advanced: false });
    expect(container.repos.sessionMessages.create).not.toHaveBeenCalled();
  });
});
