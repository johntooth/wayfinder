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
  sessionUploads: Pick<ISessionUploadRepository, "create" | "delete">;
  documentIndexer: IDocumentIndexer;
  documentChunks: Pick<IDocumentChunkRepository, "deleteByStoragePath">;
  hashBytes: Sha256Bytes;
}

export interface CarryHandoffDocumentsInput {
  toSessionId: string;
  uploads: SessionUpload[];
}

// Copies uploads into a handoff's target session (ADR-077 §3). Copies rather
// than references, so the target owner needs no access to the source session
// and the copy survives that session being swept. Either every upload is copied
// or none is: a half-carried set would look complete to the target's owner.
export class CarryHandoffDocuments {
  constructor(private readonly dependencies: CarryHandoffDocumentsDependencies) {}

  async execute(input: CarryHandoffDocumentsInput): Promise<Result<CarriedDocumentRecord[]>> {
    const carried: Array<CarriedDocumentRecord & { storagePath: string }> = [];
    for (const upload of input.uploads) {
      const copied = await this.copy(upload, input.toSessionId);
      if (copied.error) {
        await this.undo(carried);
        return copied;
      }
      carried.push(copied.data);
    }
    return ok(carried.map(({ storagePath: _storagePath, ...record }) => record));
  }

  private async copy(
    upload: SessionUpload,
    toSessionId: string,
  ): Promise<Result<CarriedDocumentRecord & { storagePath: string }>> {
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
    return ok({
      fromUploadId: upload.id,
      toUploadId: created.data.id,
      filename: upload.filename,
      sha256,
      storagePath,
    });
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

  private async undo(carried: Array<CarriedDocumentRecord & { storagePath: string }>): Promise<void> {
    for (const document of carried) {
      await this.dependencies.sessionUploads.delete(document.toUploadId);
      await this.dependencies.documentChunks.deleteByStoragePath(document.storagePath);
      await this.dependencies.objectStorage.delete(document.storagePath);
    }
  }
}
