import {
  err,
  mergeFieldResults,
  ok,
  receiptMatches,
  statusAfterFailure,
  type DocumentOutcome,
  type ExtractionDocument,
  type ExtractionPromptBudget,
  type ExtractionFieldResult,
  type ExtractionRun,
  type ExtractionSchema,
  type IDocumentExtractor,
  type IExtractionRunRepository,
  type ILanguageModel,
  type IObjectStorage,
  type IStageReceiptRepository,
  type MergeOptions,
  type Result,
  type StageReceiptKey,
} from "@wayfinder/domain";
import { digestOf, sha256Hex } from "../../services/digest";
import { extractDocumentFields } from "./extract-document-fields";

// A weakly-readable document has no text layer (e.g. a scanned PDF); it is
// classified unreadable without a model call (phase §4).
const isReadableText = (text: string): boolean => text.trim().length > 0;

interface RecordContext {
  label: string;
  note: string;
  multiFile: boolean;
}

// Free-text fields are combined across a record's files rather than won by one.
const narrativeKeys = (schema: ExtractionSchema): ReadonlySet<string> =>
  new Set(schema.fields.filter((field) => field.field.type === "narrative").map((field) => field.field.key));

// The file's own name without its folder or extension, as a reader would cite it.
const sourceLabel = (document: ExtractionDocument): string => {
  const name = document.treePath.split("/").pop() || document.filename;
  return name.replace(/\.[^.]+$/, "");
};

// A file's path is chosen by whoever uploaded it and is read by the model as
// part of its instructions, so it goes in as one quoted line of bounded length.
const PROMPT_NAME_MAX_CHARS = 200;
const promptName = (treePath: string): string => {
  const singleLine = treePath.replace(/[\u0000-\u001f\u007f"]+/g, " ").replace(/\s+/g, " ").trim();
  return `"${singleLine.slice(0, PROMPT_NAME_MAX_CHARS)}"`;
};

// What a session run adds to a document's work: the digest of the stage's config
// and the model, which together with the document's content hash decide whether
// a receipt lets the unit be skipped (ADR-072 §4).
// Carried-over fields cite the earlier run's document. The bytes are the same,
// so the anchor still holds, but it must name this run's document: a reader or a
// re-check only knows the run's own documents.
const citingDocument = (
  fields: ExtractionFieldResult[],
  earlierDocumentId: string,
  documentId: string,
): ExtractionFieldResult[] =>
  fields.map((field) => {
    if (field.sourceRef?.documentId !== earlierDocumentId) return field;
    return { ...field, sourceRef: { ...field.sourceRef, documentId } };
  });

export interface SessionRunContext {
  stageConfigDigest: string;
  model: string;
}

export interface ProcessExtractionTaskInput {
  document: ExtractionDocument;
  schema: ExtractionSchema;
  sessionRun?: SessionRunContext;
}

export interface ProcessedDocument {
  run: ExtractionRun;
  // The unit was not run because a receipt matched; its earlier output was
  // carried over instead.
  skipped: boolean;
}

// What extracting one document's bytes ended in. `completed` is true only when
// fields were extracted and attached, which is the only outcome worth a receipt.
interface Extracted {
  run: ExtractionRun;
  completed: boolean;
  outputDigest: string | null;
}

// A coarse, server-side per-call cost used only to advance the run's cost
// accumulator so the per-run ceiling guard (ADR-033 §9) has a real number to
// check. Precise usage→USD pricing is inherited by org/user caps through the
// decorated model; refining this per-call figure is deferred.
const DEFAULT_COST_PER_CALL_USD = 0;

export interface ProcessExtractionTaskOptions {
  costPerCallUsd?: number;
  // Resolved per document so an admin's limit change applies to the next claim
  // without a worker restart (issue #335). Omitted means the code defaults.
  resolvePromptBudget?: () => Promise<ExtractionPromptBudget>;
}

// Processes one claimed document (phase §5): fetch its bytes, extract text,
// classify unreadable, else pull the schema's fields and merge them into the
// owning record. On a provider quota breach the document is returned to the
// queue and the error propagates so the worker can pause the run cleanly. Any
// other failure retries up to the attempt cap, then lands as `failed`. Returns
// the updated run so the worker can check the preview boundary and drain.
export class ProcessExtractionTask {
  constructor(
    private readonly runs: IExtractionRunRepository,
    private readonly storage: IObjectStorage,
    private readonly extractor: IDocumentExtractor,
    private readonly languageModel: ILanguageModel,
    private readonly options: ProcessExtractionTaskOptions = {},
    // Present only where session runs are wired; a standalone run never reads it.
    private readonly receipts?: IStageReceiptRepository,
  ) {}

  async execute(input: ProcessExtractionTaskInput): Promise<Result<ExtractionRun>> {
    const processed = await this.processDocument(input);
    if (processed.error) return processed;
    return ok(processed.data.run);
  }

  // A session run first asks whether this exact document has already been
  // extracted under this config and model, and if so reuses that output. The
  // engine tallies skipped units from the flag; everything else it reads from
  // the database counts at drain.
  async processDocument(input: ProcessExtractionTaskInput): Promise<Result<ProcessedDocument>> {
    const { document } = input;

    const bytes = await this.storage.get(document.storageKey);
    if (bytes.error) {
      const settled = await this.settleFailure(document, "Could not read the stored document.");
      if (settled.error) return settled;
      return ok({ run: settled.data, skipped: false });
    }

    const receiptKey = await this.receiptKeyFor(input, bytes.data);
    if (receiptKey) {
      const reused = await this.reuseEarlierOutput(input, receiptKey);
      if (reused.error) return reused;
      if (reused.data) return ok({ run: reused.data, skipped: true });
    }

    const extracted = await this.extractFromBytes(input, bytes.data);
    if (extracted.error) return extracted;
    if (receiptKey && extracted.data.completed) {
      await this.receipts?.record({
        ...receiptKey,
        runId: document.runId,
        documentId: document.id,
        outputDigest: extracted.data.outputDigest,
      });
    }
    return ok({ run: extracted.data.run, skipped: false });
  }

  private async receiptKeyFor(
    input: ProcessExtractionTaskInput,
    bytes: Buffer,
  ): Promise<StageReceiptKey | null> {
    if (!input.sessionRun || !this.receipts) return null;
    return {
      sourceSha256: await sha256Hex(bytes),
      stage: "extract",
      stageConfigDigest: input.sessionRun.stageConfigDigest,
      model: input.sessionRun.model,
    };
  }

  // Only a document that is the whole of its record can be reused: a record
  // built from several files holds fields merged across them, and copying that
  // onto one file's record would attribute its siblings' answers to it.
  private async reuseEarlierOutput(
    input: ProcessExtractionTaskInput,
    key: StageReceiptKey,
  ): Promise<Result<ExtractionRun | null>> {
    const { document } = input;
    if (!document.recordId || !this.receipts) return ok(null);

    const found = await this.receipts.findMatching(key);
    if (found.error) return found;
    if (!found.data || !receiptMatches(found.data, key)) return ok(null);

    const earlierFields = await this.earlierFields(found.data.documentId);
    if (!earlierFields) return ok(null);
    const earlier = citingDocument(earlierFields, found.data.documentId, document.id);

    const current = await this.recordContext(document);
    if (current.multiFile) return ok(null);

    const merged = await this.mergeIntoRecord(document.recordId, earlier, {});
    if (merged.error) return merged;

    const settled = await this.runs.settleDocument(document.id, { status: "complete", error: null }, 0);
    if (settled.error) return settled;
    await this.receipts.record({
      ...key,
      runId: document.runId,
      documentId: document.id,
      outputDigest: await digestOf(earlier),
    });
    return ok(settled.data);
  }

  private async earlierFields(documentId: string): Promise<ExtractionFieldResult[] | null> {
    const earlierDocument = await this.runs.getDocument(documentId);
    if (earlierDocument.error || !earlierDocument.data?.recordId) return null;
    const record = await this.runs.getRecord(earlierDocument.data.recordId);
    if (record.error || !record.data) return null;
    if (record.data.sourceDocumentIds.length !== 1 || record.data.fields.length === 0) return null;
    return record.data.fields;
  }

  private async extractFromBytes(
    input: ProcessExtractionTaskInput,
    bytes: Buffer,
  ): Promise<Result<Extracted>> {
    const { document } = input;

    const extracted = await this.extractor.extract({
      buffer: bytes,
      mimeType: document.mimeType,
      filename: document.filename,
    });
    const text = extracted.error ? "" : extracted.data;

    if (!isReadableText(text)) {
      const settled = await this.runs.settleDocument(
        document.id,
        { status: "unreadable", error: "No readable text — the document may be a scanned image." },
        0,
      );
      if (settled.error) return settled;
      return ok({ run: settled.data, completed: false, outputDigest: null });
    }

    return this.extractAndAttach(input, text);
  }

  private async extractAndAttach(
    input: ProcessExtractionTaskInput,
    text: string,
  ): Promise<Result<Extracted>> {
    const { document, schema } = input;

    const context = await this.recordContext(document);
    const fields = await extractDocumentFields(this.languageModel, {
      fields: schema.fields,
      recordLabel: context.label,
      documentTexts: [{ documentId: document.id, filename: document.filename, text }],
      contextDocs: schema.output.contextDocs,
      instruction: [schema.input.guidance.trim(), context.note].filter(Boolean).join("\n\n"),
      budget: await this.options.resolvePromptBudget?.(),
    });
    if (fields.error) {
      // A cap breach is not a document failure: leave the document re-claimable
      // and let the worker pause the run at paused_cap (ADR-033 §9).
      if (fields.error.code === "QUOTA_EXCEEDED") {
        await this.runs.settleDocument(document.id, { status: "pending", error: null }, 0);
        return err(fields.error);
      }
      const failed = await this.settleFailure(document, fields.error.message);
      if (failed.error) return failed;
      return ok({ run: failed.data, completed: false, outputDigest: null });
    }

    if (document.recordId) {
      const combineKeys = context.multiFile ? narrativeKeys(schema) : undefined;
      const merge = await this.mergeIntoRecord(document.recordId, fields.data, {
        combineKeys,
        sourceLabel: context.multiFile ? sourceLabel(document) : undefined,
      });
      if (merge.error) return merge;
    }

    const settled = await this.runs.settleDocument(
      document.id,
      { status: "complete", error: null },
      this.options.costPerCallUsd ?? DEFAULT_COST_PER_CALL_USD,
    );
    if (settled.error) return settled;
    return ok({ run: settled.data, completed: true, outputDigest: await digestOf(fields.data) });
  }

  // Each file of a many-files record is extracted alone and the answers merged by
  // confidence, so a file that cannot see its siblings must not report them as
  // missing (a confident "not included" outranks the file that has the answer).
  // A lookup failure falls back to the file on its own, as before.
  private async recordContext(document: ExtractionDocument): Promise<RecordContext> {
    const alone = { label: document.filename, note: "", multiFile: false };
    if (!document.recordId) return alone;
    const record = await this.runs.getRecord(document.recordId);
    if (record.error || !record.data) return alone;
    if (record.data.sourceDocumentIds.length < 2) {
      return { label: record.data.label || document.filename, note: "", multiFile: false };
    }

    const siblings = await this.recordDocuments(record.data.sourceDocumentIds);
    if (!siblings) return alone;
    const names = siblings.map((candidate) =>
      candidate.id === document.id ? `${promptName(candidate.treePath)} (this file)` : promptName(candidate.treePath),
    );
    const note = [
      `${names.length} files make up this record: ${names.join("; ")}.`,
      `You are reading only ${promptName(document.treePath)}. Each file is extracted on its own and the answers are combined: for most fields the most confident answer is kept; for narrative fields every file's answer is kept, each under its file's name.`,
      "Answer from this file. Where it says nothing about a field, return an empty value with confidence 0 so another file's answer is used.",
      "In a narrative field, write only what this file says. Never say that something is absent from this file, or that a reader should check another file: the other files' answers sit beside yours.",
      "Never report one of these files as missing or not provided, and do not judge consistency between files you cannot see.",
    ].join(" ");
    return { label: record.data.label || document.filename, note, multiFile: true };
  }

  // Fetched by id: a record holds a handful of files, while the run can hold
  // thousands, and this runs once per file.
  private async recordDocuments(documentIds: string[]): Promise<ExtractionDocument[] | null> {
    const documents: ExtractionDocument[] = [];
    for (const documentId of documentIds) {
      const found = await this.runs.getDocument(documentId);
      if (found.error) return null;
      if (found.data) documents.push(found.data);
    }
    return documents;
  }

  private async mergeIntoRecord(
    recordId: string,
    incoming: ExtractionFieldResult[],
    options: MergeOptions,
  ): Promise<Result<void>> {
    const record = await this.runs.getRecord(recordId);
    if (record.error) return record;

    const existing = record.data?.fields ?? [];
    return this.runs.saveRecordFields(recordId, mergeFieldResults(existing, incoming, options));
  }

  private async settleFailure(
    document: ExtractionDocument,
    error: string,
  ): Promise<Result<ExtractionRun>> {
    const outcome: DocumentOutcome = { status: statusAfterFailure(document.attempts), error };
    return this.runs.settleDocument(document.id, outcome, 0);
  }
}
