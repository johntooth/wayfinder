import { describe, expect, it } from "vitest";
import type { FlowContextDoc } from "./flow";
import type { FlowSnapshot } from "./flow-version";
import { withKnowledgeHashes } from "./flow-version";

const doc = (overrides: Partial<FlowContextDoc> = {}): FlowContextDoc => ({
  id: "doc-1",
  filename: "policy.pdf",
  mimeType: "application/pdf",
  sizeBytes: 10,
  storagePath: "flow/policy.pdf",
  extractedText: "Policy text",
  extractionStatus: "complete",
  ...overrides,
});

const snapshotWith = (contextDocs: FlowContextDoc[]): FlowSnapshot => ({
  flow: { name: "Flow", description: null, icon: null, expertRole: null, contextDocs },
  nodes: [],
  edges: [],
});

describe("withKnowledgeHashes", () => {
  it("stamps each knowledge document with the hash of its text", () => {
    const hashed = withKnowledgeHashes(snapshotWith([doc()]), (text) => `hash(${text})`);

    expect(hashed.flow.contextDocs[0]?.sha256).toBe("hash(Policy text)");
  });

  it("leaves a document with no extracted text unhashed", () => {
    const hashed = withKnowledgeHashes(
      snapshotWith([doc({ extractedText: null })]),
      (text) => `hash(${text})`,
    );

    expect(hashed.flow.contextDocs[0]?.sha256).toBeNull();
  });

  it("does not change the snapshot it was given", () => {
    const original = snapshotWith([doc()]);

    withKnowledgeHashes(original, () => "hash");

    expect(original.flow.contextDocs[0]?.sha256).toBeUndefined();
  });
});
