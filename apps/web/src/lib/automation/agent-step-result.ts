import { isUnattendedOrigin, type AiTurnPayload, type AutoNodeConfig, type FlowNode, type FlowNodeType } from "@wayfinder/domain";
import type { getContainer } from "@/lib/container";
import { kickUnattendedRun, prepareConversationalStep } from "./unattended-runs";

type Container = ReturnType<typeof getContainer>;

// Steps the run driver can take without a person (ADR-065 §2).
const DRIVER_STEPS: readonly FlowNodeType[] = ["ai_task", "email", "auto", "mcp"];

export interface AgentStepResult {
  sessionId: string;
  correlationId?: string;
  nodeId: string;
  status: "completed" | "failed";
  data: Record<string, unknown>;
  message?: string;
}

// An A2A agent step's result (its task, polled to the end): record it in the chat,
// apply it as any auto result is applied, then hand the session to whatever
// comes next. A stale or repeated result is ignored.
export const applyAgentStepResult = async (
  container: Container,
  result: AgentStepResult,
): Promise<{ applied: boolean; advanced: boolean } | { error: string }> => {
  const node = await container.repos.flowNodes.findById(result.nodeId);
  const applied = await container.useCases.applyAutoNodeResult.execute(result);
  if (applied.error) return { error: applied.error.message };
  if (!applied.data.applied) return applied.data;

  await postSystemMessage(container, result, node.error ? null : node.data, applied.data.request);
  if (applied.data.advanced) await continueSession(container, result.sessionId);
  return applied.data;
};

// Conversational steps read earlier results only from messages' gathered
// context (buildGatheredContext), never from step outputs: without this an agent's
// findings would be invisible to the step that writes them up.
// The request rides along (stepRequest) so the step's result card shows what the
// agent was asked as well as what it answered, a failure included.
const gatheredFrom = (
  result: AgentStepResult,
  node: FlowNode | null,
  stepName: string,
  request: Record<string, string> | undefined,
): AiTurnPayload | null => {
  const stepRequest = request ? { stepRequest: request } : {};
  const rationale = "Agent step result (A2A task).";
  if (result.status !== "completed") {
    return request ? { response: "", rationale, stepCompleteConfidence: 0, contextGathered: [], ...stepRequest } : null;
  }
  const fields = ((node?.config ?? {}) as unknown as AutoNodeConfig).responseFields ?? [];
  const contextGathered = fields.flatMap((field) => {
    const value = result.data[field.key];
    if (value === undefined || value === null || value === "") return [];
    return [{ key: `${stepName}: ${field.label}`, value: typeof value === "string" ? value : JSON.stringify(value) }];
  });
  return { response: "", rationale, stepCompleteConfidence: 0, contextGathered, ...stepRequest };
};

const postSystemMessage = async (
  container: Container,
  result: AgentStepResult,
  node: FlowNode | null,
  request: Record<string, string> | undefined,
) => {
  const stepName = node?.name ?? "Agent step";
  const content =
    result.status === "completed"
      ? `Completed agent step: ${stepName}.${result.message ? ` ${result.message}` : ""}`
      : `This agent step (${stepName}) could not finish: ${result.message ?? "the agent reported a failure"}.`;
  const created = await container.repos.sessionMessages.create({
    sessionId: result.sessionId,
    role: "system",
    content,
    stepNodeId: result.nodeId,
    aiPayload: gatheredFrom(result, node, stepName, request),
  });
  const events = container.services.sessionEvents;
  if (!created.error && typeof created.data.seq === "number") {
    await events.publish(result.sessionId, { type: "message.created", seq: created.data.seq }).catch(() => undefined);
  }
  await events.publish(result.sessionId, { type: "session.updated" }).catch(() => undefined);
};

const continueSession = async (container: Container, sessionId: string) => {
  const session = await container.repos.sessions.findById(sessionId);
  if (session.error || !session.data?.currentNodeId) return;
  const node = await container.repos.flowNodes.findById(session.data.currentNodeId);
  if (node.error || !node.data) return;

  if (isUnattendedOrigin(session.data.origin) || DRIVER_STEPS.includes(node.data.type)) {
    kickUnattendedRun(container, { sessionId });
    return;
  }
  if (node.data.type === "conversational") await prepareConversationalStep(container, session.data, node.data);
};
