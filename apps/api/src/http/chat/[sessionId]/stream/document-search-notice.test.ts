import { describe, expect, it, vi } from "vitest";
import { domainError, err, ok, type RetrievedChunk, type SessionMessage } from "@wayfinder/domain";
import {
  DOCUMENT_SEARCH_FAILED_NOTE,
  persistDocumentSearchNotice,
  settleDocumentSearch,
  type SettleDocumentSearchInput,
} from "./document-search-notice";

const chunk = { filename: "policy.pdf", chunkIndex: 0, chunkText: "text" } as unknown as RetrievedChunk;
const loadFailure = domainError(
  "AI_PROVIDER_FAILED",
  "The local embedding model could not be loaded.",
  new Error("fetch failed"),
);

const scenario = (overrides: Partial<SettleDocumentSearchInput> = {}) => {
  const log = vi.fn(async () => ok(true as const));
  const input: SettleDocumentSearchInput = {
    container: { services: { errorLogger: { log } } } as unknown as SettleDocumentSearchInput["container"],
    result: err(loadFailure),
    flow: { id: "flow-1", contextDocs: [{ id: "doc-1" }] } as unknown as SettleDocumentSearchInput["flow"],
    hasUploads: false,
    sessionId: "sess-1",
    stepNodeId: "node-1",
    userId: "user-1",
    recentMessages: [],
    ...overrides,
  };
  return { input, log };
};

const noticeOnStep = (stepNodeId: string) =>
  ({ role: "system", content: DOCUMENT_SEARCH_FAILED_NOTE, stepNodeId }) as unknown as SessionMessage;

describe("settleDocumentSearch", () => {
  it("passes the excerpts through and reports nothing when the search worked", async () => {
    const { input, log } = scenario({ result: ok([chunk]) });

    expect(await settleDocumentSearch(input)).toEqual({ retrievedChunks: [chunk], shouldNotify: false });
    expect(log).not.toHaveBeenCalled();
  });

  it("carries on without excerpts and records the cause for admins when the search failed", async () => {
    const { input, log } = scenario();

    expect(await settleDocumentSearch(input)).toEqual({ retrievedChunks: [], shouldNotify: true });
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({
        level: "error",
        message: "Document search failed: The local embedding model could not be loaded.",
        page: "api/chat/sess-1/stream",
        userId: "user-1",
        metadata: expect.objectContaining({ flowId: "flow-1", stepNodeId: "node-1", cause: "fetch failed" }),
      }),
    );
  });

  it("notifies when the only documents are the chat's own uploads", async () => {
    const flow = { id: "flow-1", contextDocs: [] } as unknown as SettleDocumentSearchInput["flow"];

    expect((await settleDocumentSearch(scenario({ flow, hasUploads: true }).input)).shouldNotify).toBe(true);
  });

  it("records the failure but does not notify when there were no documents to search", async () => {
    const flow = { id: "flow-1", contextDocs: [] } as unknown as SettleDocumentSearchInput["flow"];
    const { input, log } = scenario({ flow });

    expect((await settleDocumentSearch(input)).shouldNotify).toBe(false);
    expect(log).toHaveBeenCalledTimes(1);
  });

  it("does not repeat the notice on a step that already shows it", async () => {
    const { input, log } = scenario({ recentMessages: [noticeOnStep("node-1")] });

    expect((await settleDocumentSearch(input)).shouldNotify).toBe(false);
    expect(log).toHaveBeenCalledTimes(1);
  });

  it("notifies again on a later step", async () => {
    const { input } = scenario({ recentMessages: [noticeOnStep("node-0")] });

    expect((await settleDocumentSearch(input)).shouldNotify).toBe(true);
  });
});

describe("persistDocumentSearchNotice", () => {
  it("does not fail the turn when the notice cannot be saved", async () => {
    const container = {
      repos: { sessionMessages: { create: vi.fn().mockRejectedValue(new Error("database is gone")) } },
    } as unknown as SettleDocumentSearchInput["container"];

    await expect(persistDocumentSearchNotice(container, "sess-1", "node-1")).resolves.toBeUndefined();
  });
});
