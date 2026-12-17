import {
  anchorSourceRef,
  ok,
  type EvidenceCheck,
  type IAuditLogger,
  type IDocumentExtractor,
  type IExtractionRunRepository,
  type IObjectStorage,
  type Result,
} from "@wayfinder/domain";

export interface ReverifyRunEvidenceInput {
  runId: string;
  actorId: string | null;
}

export interface EvidenceCheckChange {
  recordId: string;
  fieldKey: string;
  documentId: string;
  from: EvidenceCheck;
  to: EvidenceCheck;
}

export interface ReverifyRunEvidenceResult {
  // Fields whose check was recomputed.
  checked: number;
  changes: EvidenceCheckChange[];
  // Documents whose text could not be read now. Their fields are not counted as
  // failed: not being able to read a document proves nothing about its quote.
  unreadableDocumentIds: string[];
}

// Recomputes every labelled check on a run against the documents as they are now
// (ADR-073 §4). The label written with a field is a record of the moment it was
// written, not a proof: sources and extraction code change. The stored records
// are left as they are; what changed goes to the audit log, which is where a
// decision-time check (ADR-078) reads the answer.
//
// Fields written before checks were labelled carry no `check` to compare, so
// they are skipped rather than reported as having changed from nothing.
export class ReverifyRunEvidence {
  constructor(
    private readonly runs: IExtractionRunRepository,
    private readonly storage: IObjectStorage,
    private readonly extractor: IDocumentExtractor,
    private readonly auditLogger: IAuditLogger,
  ) {}

  async execute(input: ReverifyRunEvidenceInput): Promise<Result<ReverifyRunEvidenceResult>> {
    const records = await this.runs.listRecords(input.runId);
    if (records.error) return records;
    const documents = await this.runs.listDocuments(input.runId);
    if (documents.error) return documents;

    const textByDocumentId = new Map<string, string | null>();
    const readText = async (documentId: string): Promise<string | null> => {
      const cached = textByDocumentId.get(documentId);
      if (cached !== undefined) return cached;
      const document = documents.data.find((candidate) => candidate.id === documentId);
      const text = document ? await this.readDocumentText(document) : null;
      textByDocumentId.set(documentId, text);
      return text;
    };

    const changes: EvidenceCheckChange[] = [];
    let checked = 0;
    for (const record of records.data) {
      for (const field of record.fields) {
        const { sourceRef } = field;
        if (!sourceRef?.check) continue;
        const text = await readText(sourceRef.documentId);
        if (text === null) continue;
        checked += 1;
        const current = anchorSourceRef(sourceRef, text).check;
        if (current === sourceRef.check || current === undefined) continue;
        changes.push({
          recordId: record.id,
          fieldKey: field.key,
          documentId: sourceRef.documentId,
          from: sourceRef.check,
          to: current,
        });
      }
    }

    const unreadableDocumentIds = [...textByDocumentId]
      .filter(([, text]) => text === null)
      .map(([documentId]) => documentId);

    await this.auditLogger.log({
      actorId: input.actorId,
      action: "extraction_run.evidence_reverified",
      resourceType: "extraction_run",
      resourceId: input.runId,
      metadata: { checked, changes, unreadableDocumentIds },
    });

    return ok({ checked, changes, unreadableDocumentIds });
  }

  private async readDocumentText(document: {
    storageKey: string;
    mimeType: string;
    filename: string;
  }): Promise<string | null> {
    const bytes = await this.storage.get(document.storageKey);
    if (bytes.error) return null;
    const extracted = await this.extractor.extract({
      buffer: bytes.data,
      mimeType: document.mimeType,
      filename: document.filename,
    });
    return extracted.error ? null : extracted.data;
  }
}
