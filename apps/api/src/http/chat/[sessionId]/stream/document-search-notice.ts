import type { Flow, Result, RetrievedChunk, SessionMessage, TurnStreamWriter } from "@wayfinder/domain";
import type { getContainer } from "~api/lib/container";

type Container = ReturnType<typeof getContainer>;

export const DOCUMENT_SEARCH_FAILED_NOTE =
  "Reference documents could not be searched, so replies may not reflect them. The problem has been logged for your administrator.";

export interface SettleDocumentSearchInput {
  container: Container;
  result: Result<RetrievedChunk[]>;
  flow: Flow;
  hasUploads: boolean;
  sessionId: string;
  stepNodeId: string | null;
  userId: string;
  // Read for an earlier notice on this step, so an outage is announced once per
  // step rather than under every reply.
  recentMessages: readonly SessionMessage[];
}

export interface SettledDocumentSearch {
  retrievedChunks: RetrievedChunk[];
  shouldNotify: boolean;
}

// A reply without excerpts is worth more than no reply, so a failed search never
// fails the turn. It used to pass in silence, which left an ungrounded reply
// looking like a grounded one.
export async function settleDocumentSearch(
  input: SettleDocumentSearchInput,
): Promise<SettledDocumentSearch> {
  const { container, result, flow, hasUploads, sessionId, stepNodeId, userId, recentMessages } = input;
  if (!result.error) return { retrievedChunks: result.data, shouldNotify: false };

  const { cause, message } = result.error;
  await container.services.errorLogger.log({
    level: "error",
    message: `Document search failed: ${message}`,
    stack: cause instanceof Error ? cause.stack ?? null : null,
    userId,
    page: `api/chat/${sessionId}/stream`,
    metadata: {
      sessionId,
      flowId: flow.id,
      stepNodeId,
      cause: cause instanceof Error ? cause.message : null,
    },
  });

  const hasDocuments = flow.contextDocs.length > 0 || hasUploads;
  const alreadyNotified = recentMessages.some(
    (row) => row.stepNodeId === stepNodeId && row.content === DOCUMENT_SEARCH_FAILED_NOTE,
  );
  return { retrievedChunks: [], shouldNotify: hasDocuments && !alreadyNotified };
}

export function writeDocumentSearchNotice(writer: TurnStreamWriter): void {
  writer.endBubble();
  writer.writeText(DOCUMENT_SEARCH_FAILED_NOTE);
}

// Persisted after the reply, never before it: the page counts stored rows to
// decide which streamed messages it already shows, so an extra row ahead of the
// reply hides the reply while it streams. Best-effort, like the cross-check notes.
export async function persistDocumentSearchNotice(
  container: Container,
  sessionId: string,
  stepNodeId: string | null,
): Promise<void> {
  await container.repos.sessionMessages
    .create({ sessionId, role: "system", content: DOCUMENT_SEARCH_FAILED_NOTE, stepNodeId })
    .catch(() => undefined);
}
