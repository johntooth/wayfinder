import {
  err,
  ok,
  type CarriedDocumentRecord,
  type IDocumentChunkRepository,
  type IDocumentIndexer,
  type IObjectStorage,
  type ISessionUploadRepository,
  type Result,
  type SessionUpload,
  type Sha256Bytes,
} from "@wayfinder/domain";

export interface CarryHandoffDocumentsDependencies {
  objectStorage: Pick<IObjectStorage, "get" | "put" | "delete">;
  sessionUploads: Pick<ISessionUploadRepository, "create" | "delete" | "listBySession">;
  documentIndexer: IDocumentIndexer;
  documentChunks: Pick<IDocumentChunkRepository, "deleteByStoragePath">;
  hashBytes: Sha256Bytes;
}

export interface CarryHandoffDocumentsInput {
  toSessionId: string;
  uploads: SessionUpload[];
}

type StoredCopy = Pick<SessionUpload, "id" | "sha256" | "storagePath">;

const recordOf = (upload: SessionUpload, copy: Pick<SessionUpload, "id" | "sha256">): CarriedDocumentRecord => ({
  fromUploadId: upload.id,
  toUploadId: copy.id,
  filename: upload.filename,
  sha256: copy.sha256,
});

// Copies uploads into a handoff's target session (ADR-077 §3). Copies rather
// than references, so the target owner needs no access to the source session
// and the copy survives that session being swept. Either every upload is copied
// or none is: a half-carried set would look complete to the target's owner. An
// upload the target already holds a copy of is referred to, not copied again: a
// redone contribution carries mostly the same files to the same session, and a
// second copy would land on the first one's path.
export class CarryHandoffDocuments {
  constructor(private readonly dependencies: CarryHandoffDocumentsDependencies) {}

  async execute(input: CarryHandoffDocumentsInput): Promise<Result<CarriedDocumentRecord[]>> {
    const held = await this.dependencies.sessionUploads.listBySession(input.toSessionId);
    if (held.error) return held;

    const records: CarriedDocumentRecord[] = [];
    const copies: StoredCopy[] = [];
    for (const upload of input.uploads) {
      const existing = held.data.find((candidate) => candidate.handedOffFromUploadId === upload.id);
      if (existing) {
        records.push(recordOf(upload, existing));
        continue;
      }
      const copied = await this.copy(upload, input.toSessionId);
      if (copied.error) {
        await this.undo(copies);
        return copied;
      }
      copies.push(copied.data);
      records.push(recordOf(upload, copied.data));
    }
    return ok(records);
  }

  private async copy(upload: SessionUpload, toSessionId: string): Promise<Result<StoredCopy>> {
    const bytes = await this.dependencies.objectStorage.get(upload.storagePath);
    if (bytes.error) return bytes;

    // The source id keeps two same-named files from colliding on the unique path.
    const storagePath = `session/${toSessionId}/handoff-${upload.id}-${upload.filename}`;
    const stored = await this.dependencies.objectStorage.put(storagePath, bytes.data, upload.mimeType);
    if (stored.error) return stored;

    const sha256 = this.dependencies.hashBytes(bytes.data);
    const created = await this.dependencies.sessionUploads.create({
      sessionId: toSessionId,
      messageId: null,
      filename: upload.filename,
      mimeType: upload.mimeType,
      sizeBytes: upload.sizeBytes,
      storagePath,
      extractedText: upload.extractedText,
      extractionStatus: upload.extractionStatus,
      sha256,
      handedOffFromUploadId: upload.id,
    });
    if (created.error) {
      await this.dependencies.objectStorage.delete(storagePath);
      return err(created.error);
    }

    await this.index(upload, toSessionId, storagePath);
    return ok({ id: created.data.id, sha256, storagePath });
  }

  // Retrieval is an aid on top of the whole-document injection every turn gets,
  // so a copy that could not be indexed is still a usable copy.
  private async index(upload: SessionUpload, toSessionId: string, storagePath: string): Promise<void> {
    if (!upload.extractedText) return;
    await this.dependencies.documentIndexer.indexDocument({
      flowId: null,
      sessionId: toSessionId,
      sourceType: "session_upload",
      storagePath,
      filename: upload.filename,
      text: upload.extractedText,
    });
  }

  private async undo(copies: StoredCopy[]): Promise<void> {
    for (const copy of copies) {
      await this.dependencies.sessionUploads.delete(copy.id);
      await this.dependencies.documentChunks.deleteByStoragePath(copy.storagePath);
      await this.dependencies.objectStorage.delete(copy.storagePath);
    }
  }
}
