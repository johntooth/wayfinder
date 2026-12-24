import {
  buildInputsUpdatedMessage,
  ok,
  runStartedInsights,
  type ISessionMessageRepository,
  type ISessionRepository,
  type Result,
  type Session,
  type TriggerInput,
} from "@wayfinder/domain";

export interface ReplaceStartingInputsDependencies {
  sessions: Pick<ISessionRepository, "update">;
  sessionMessages: Pick<ISessionMessageRepository, "create">;
}

// A session keeps the inputs it was started with, and its steps read them. When
// the contribution that supplied them is redone, they would go on showing the
// values that were sent back, so the new ones take their place. What was first
// sent stays on the superseded handoff row.
export const replaceStartingInputs = async (
  dependencies: ReplaceStartingInputsDependencies,
  input: { session: Session; sourceName: string; declared: TriggerInput[]; inputs: Record<string, unknown> },
): Promise<Result<true>> => {
  const { session, sourceName, declared, inputs } = input;
  const updated = await dependencies.sessions.update(session.id, {
    triggerPayload: { inputs, raw: inputs, itemId: null },
  });
  if (updated.error) return updated;

  // Insights are read newest last, so these override the ones the run opened with.
  const content = buildInputsUpdatedMessage(sourceName);
  const told = await dependencies.sessionMessages.create({
    sessionId: session.id,
    role: "system",
    content,
    stepNodeId: session.currentNodeId,
    aiPayload: {
      response: content,
      rationale: "",
      stepCompleteConfidence: 0,
      contextGathered: runStartedInsights({ origin: "handoff", declared, inputs, raw: inputs }),
    },
  });
  if (told.error) return told;
  return ok(true);
};
