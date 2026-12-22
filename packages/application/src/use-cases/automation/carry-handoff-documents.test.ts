import { describe, expect, it, vi } from "vitest";
import { domainError, err, ok, type SessionUpload } from "@wayfinder/domain";
import { CarryHandoffDocuments } from "./carry-handoff-documents";

const upload = (overrides: Partial<SessionUpload> = {}): SessionUpload => ({
  id: "upload-1",
  sessionId: "session-a",
  messageId: null,
  filename: "contract.pdf",
  mimeType: "application/pdf",
  sizeBytes: 5,
  storagePath: "session/session-a/contract.pdf",
  extractedText: "Contract text",
  extractionStatus: "complete",
  sha256: "src-hash",
  handedOffFromUploadId: null,
  createdAt: new Date(0),
  updatedAt: new Date(0),
  ...overrides,
});

const build = (options: { putFails?: boolean; createFails?: boolean; held?: SessionUpload[] } = {}) => {
  const stored = new Map<string, Buffer>();
  const created: Array<Record<string, unknown>> = [];
  const deleted: string[] = [];
  const indexed: Array<Record<string, unknown>> = [];
  let counter = 0;

  const carrier = new CarryHandoffDocuments({
    objectStorage: {
      get: async () => ok(Buffer.from("bytes")),
      put: async (key: string, data: Buffer) => {
        if (options.putFails) return err(domainError("INFRA_FAILURE", "storage down"));
        stored.set(key, data);
        return ok({ key });
      },
      delete: async (key: string) => {
        deleted.push(key);
        stored.delete(key);
        return ok(undefined);
      },
    },
    sessionUploads: {
      create: async (input) => {
        if (options.createFails) return err(domainError("INFRA_FAILURE", "db down"));
        counter += 1;
        created.push(input as unknown as Record<string, unknown>);
        return ok({ ...upload(), ...input, id: `copy-${counter}` } as SessionUpload);
      },
      listBySession: async () => ok(options.held ?? []),
      delete: async () => ok(undefined),
    },
    documentIndexer: {
      indexDocument: async (input) => {
        indexed.push(input as unknown as Record<string, unknown>);
        return ok({ chunkCount: 1 });
      },
    },
    documentChunks: { deleteByStoragePath: async () => ok(undefined) },
    hashBytes: () => "copy-hash",
  });

  return { carrier, stored, created, deleted, indexed };
};

describe("CarryHandoffDocuments", () => {
  it("copies each upload into the target session and records where it came from", async () => {
    const harness = build();

    const result = await harness.carrier.execute({ toSessionId: "session-b", uploads: [upload()] });

    expect(result.error).toBeUndefined();
    expect(harness.created).toHaveLength(1);
    expect(harness.created[0]).toMatchObject({
      sessionId: "session-b",
      filename: "contract.pdf",
      extractedText: "Contract text",
      handedOffFromUploadId: "upload-1",
      sha256: "copy-hash",
    });
    expect(result.data).toEqual([
      { fromUploadId: "upload-1", toUploadId: "copy-1", filename: "contract.pdf", sha256: "copy-hash" },
    ]);
  });

  it("stores the copy under the target session, leaving the source file in place", async () => {
    const harness = build();

    await harness.carrier.execute({ toSessionId: "session-b", uploads: [upload()] });

    const keys = [...harness.stored.keys()];
    expect(keys).toHaveLength(1);
    expect(keys[0]).toContain("session/session-b/");
    expect(harness.deleted).toEqual([]);
  });

  it("makes the copy retrievable in the target session", async () => {
    const harness = build();

    await harness.carrier.execute({ toSessionId: "session-b", uploads: [upload()] });

    expect(harness.indexed[0]).toMatchObject({
      flowId: null,
      sessionId: "session-b",
      sourceType: "session_upload",
      text: "Contract text",
    });
  });

  it("copies nothing and succeeds when there is nothing to carry", async () => {
    const harness = build();

    const result = await harness.carrier.execute({ toSessionId: "session-b", uploads: [] });

    expect(result.data).toEqual([]);
    expect(harness.created).toHaveLength(0);
  });

  it("removes the stored file when its row cannot be written", async () => {
    const harness = build({ createFails: true });

    const result = await harness.carrier.execute({ toSessionId: "session-b", uploads: [upload()] });

    expect(result.error?.code).toBe("INFRA_FAILURE");
    expect(harness.stored.size).toBe(0);
  });

  it("removes the copies already made when a later one fails", async () => {
    const harness = build();
    const unindexed: string[] = [];
    const unreadable = vi.fn().mockResolvedValueOnce(ok(Buffer.from("bytes"))).mockResolvedValue(err(domainError("NOT_FOUND", "gone")));
    const carrier = new CarryHandoffDocuments({
      objectStorage: {
        get: unreadable,
        put: async (key: string) => ok({ key }),
        delete: async (key: string) => {
          harness.deleted.push(key);
          return ok(undefined);
        },
      },
      sessionUploads: { create: async (input) => ok({ ...upload(), ...input, id: "copy-1" } as SessionUpload), delete: async () => ok(undefined), listBySession: async () => ok([]) },
      documentIndexer: { indexDocument: async () => ok({ chunkCount: 0 }) },
      documentChunks: {
        deleteByStoragePath: async (storagePath: string) => {
          unindexed.push(storagePath);
          return ok(undefined);
        },
      },
      hashBytes: () => "copy-hash",
    });

    const result = await carrier.execute({
      toSessionId: "session-b",
      uploads: [upload(), upload({ id: "upload-2", storagePath: "session/session-a/two.pdf" })],
    });

    expect(result.error?.code).toBe("NOT_FOUND");
    expect(harness.deleted).toHaveLength(1);
    // A rolled-back copy must not stay retrievable in the target session.
    expect(unindexed).toEqual(harness.deleted);
  });

  describe("an upload the target session already holds a copy of", () => {
    const held = upload({ id: "held-copy", sessionId: "session-b", handedOffFromUploadId: "upload-1", sha256: "held-hash" });

    it("refers to that copy rather than storing it again", async () => {
      const harness = build({ held: [held] });

      const result = await harness.carrier.execute({ toSessionId: "session-b", uploads: [upload()] });

      expect(result.data).toEqual([
        { fromUploadId: "upload-1", toUploadId: "held-copy", filename: "contract.pdf", sha256: "held-hash" },
      ]);
      expect(harness.created).toHaveLength(0);
      expect(harness.stored.size).toBe(0);
    });

    it("copies the uploads that are new alongside it, in order", async () => {
      const harness = build({ held: [held] });

      const result = await harness.carrier.execute({
        toSessionId: "session-b",
        uploads: [upload(), upload({ id: "upload-2", filename: "revised.pdf" })],
      });

      expect(result.data?.map((document) => document.toUploadId)).toEqual(["held-copy", "copy-1"]);
    });

    it("keeps that copy when a later upload fails", async () => {
      const harness = build({ held: [held], putFails: true });

      const result = await harness.carrier.execute({
        toSessionId: "session-b",
        uploads: [upload(), upload({ id: "upload-2" })],
      });

      expect(result.error).toBeDefined();
      expect(harness.deleted).toEqual([]);
    });
  });
});
