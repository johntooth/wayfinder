import type {
  ISessionUploadRepository,
  NewSessionUpload,
  Result,
  SessionUpload,
  Sha256Bytes,
} from "@wayfinder/domain";

export type AddSessionUploadInput = Omit<NewSessionUpload, "sha256" | "handedOffFromUploadId"> & {
  content: Buffer;
};

export class AddSessionUpload {
  constructor(
    private readonly sessionUploads: ISessionUploadRepository,
    private readonly hashBytes: Sha256Bytes,
  ) {}

  // The hash is taken from the bytes the caller stored, so it fingerprints the
  // file itself and not its extracted text (ADR-077 §2).
  async execute({ content, ...upload }: AddSessionUploadInput): Promise<Result<SessionUpload>> {
    return this.sessionUploads.create({ ...upload, sha256: this.hashBytes(content) });
  }
}
