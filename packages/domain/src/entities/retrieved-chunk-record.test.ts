import { describe, expect, it } from "vitest";
import type { RetrievedChunk } from "./document-chunk";
import { retrievedChunkRecords } from "./session-message";

const chunk = (overrides: Partial<RetrievedChunk> = {}): RetrievedChunk => ({
  chunkId: "chunk-1",
  chunkVersion: 3,
  filename: "policy.pdf",
  chunkIndex: 0,
  chunkText: "text the record must not keep",
  sourceType: "flow_context_doc",
  similarity: 0.8123,
  ...overrides,
});

describe("retrievedChunkRecords", () => {
  it("records the chunk id, version, source and score", () => {
    expect(retrievedChunkRecords([chunk()])).toEqual([
      { chunkId: "chunk-1", chunkVersion: 3, source: "policy.pdf", sourceType: "flow_context_doc", score: 0.8123 },
    ]);
  });

  it("records nothing for a turn that retrieved nothing", () => {
    expect(retrievedChunkRecords([])).toEqual([]);
  });
});
