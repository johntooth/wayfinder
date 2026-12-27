import {
  contributionKindsOf,
  contributionTreePath,
  err,
  latestContributionTo,
  ok,
  type ContributionDocumentSource,
  type ISessionHandoffRepository,
  type ISessionMessageRepository,
  type ISessionUploadRepository,
  type NewExtractionDocument,
  type Result,
  type Session,
} from "@wayfinder/domain";
import type { WithholdCrossOrganisationContributions } from "./withhold-cross-organisation-contributions";

export interface ResolveContributionDocumentsDependencies {
  handoffs: Pick<ISessionHandoffRepository, "listByCase">;
  sessionUploads: Pick<ISessionUploadRepository, "listBySession">;
  sessionMessages: Pick<ISessionMessageRepository, "listBySession">;
  withholding: Pick<WithholdCrossOrganisationContributions, "withheldSlots">;
}

const MIME_BY_EXTENSION: Record<string, string> = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pdf: "application/pdf",
  txt: "text/plain",
  md: "text/markdown",
};

const mimeTypeOf = (filename: string): string =>
  MIME_BY_EXTENSION[filename.split(".").pop()?.toLowerCase() ?? ""] ?? "application/octet-stream";

// The documents a case-wide analysis reads from the sessions that filled a slot
// (ADR-076, ADR-072 consequences): their uploads, the documents they generated,
// and any carried copies whose original the contributor no longer holds. Each is
// read by the run only; nothing here grants the analysing session's users access
// to the contributing session. A contribution from another organisation is read
// only when the analysing flow's acceptance allows it. A slot nobody filled, or whose contribution a
// change request replaced, supplies nothing and so shows up in coverage as missing.
export class ResolveContributionDocuments {
  constructor(private readonly dependencies: ResolveContributionDocumentsDependencies) {}

  async execute(input: {
    session: Session;
    sources: readonly ContributionDocumentSource[];
  }): Promise<Result<NewExtractionDocument[]>> {
    if (!input.session.caseId || input.sources.length === 0) return ok([]);
    const rows = await this.dependencies.handoffs.listByCase(input.session.caseId);
    if (rows.error) return err(rows.error);

    const withheld = await this.dependencies.withholding.withheldSlots({
      sessionId: input.session.id,
      slots: input.sources.map((source) => source.slot),
    });
    if (withheld.error) return err(withheld.error);

    const documents: NewExtractionDocument[] = [];
    for (const source of input.sources) {
      if (withheld.data.has(source.slot)) continue;
      const contribution = latestContributionTo(rows.data, input.session.id, source.slot);
      if (!contribution) continue;

      const supplied = await this.suppliedBy(input.session, contribution, source);
      if (supplied.error) return err(supplied.error);
      documents.push(...supplied.data);
    }
    return ok(documents);
  }

  private async suppliedBy(
    session: Session,
    contribution: { fromSessionId: string; carriedDocuments: Array<{ toUploadId: string }> },
    source: ContributionDocumentSource,
  ): Promise<Result<NewExtractionDocument[]>> {
    const kinds = contributionKindsOf(source);
    const contributor = contribution.fromSessionId;
    const documents: NewExtractionDocument[] = [];
    const place = (filename: string) => contributionTreePath(source.slot, contributor, filename);

    if (kinds.includes("upload")) {
      const [theirs, ours] = await Promise.all([
        this.dependencies.sessionUploads.listBySession(contributor),
        this.dependencies.sessionUploads.listBySession(session.id),
      ]);
      if (theirs.error) return err(theirs.error);
      if (ours.error) return err(ours.error);
      const originals = new Set(theirs.data.map((upload) => upload.id));
      const carried = new Set(contribution.carriedDocuments.map((document) => document.toUploadId));
      const copiesToKeep = ours.data.filter(
        (upload) =>
          carried.has(upload.id) && !(upload.handedOffFromUploadId && originals.has(upload.handedOffFromUploadId)),
      );
      for (const upload of [...theirs.data, ...copiesToKeep]) {
        documents.push({
          filename: upload.filename,
          treePath: place(upload.filename),
          storageKey: upload.storagePath,
          mimeType: upload.mimeType,
        });
      }
    }

    if (kinds.includes("generated")) {
      const messages = await this.dependencies.sessionMessages.listBySession(contributor);
      if (messages.error) return err(messages.error);
      for (const message of messages.data) {
        if (!message.document) continue;
        documents.push({
          filename: message.document.filename,
          treePath: place(message.document.filename),
          storageKey: message.document.storagePath,
          mimeType: mimeTypeOf(message.document.filename),
        });
      }
    }
    return ok(documents);
  }
}
