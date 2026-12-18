import type { ExtractionStatus } from "./flow";

// A file the end user uploaded during a flow session. Its extracted text becomes
// session-scoped context injected into the AI system prompt on every subsequent
// turn — the session-level counterpart to FlowContextDoc.
export interface SessionUpload {
  id: string;
  sessionId: string;
  // The user message this file accompanied, if any. Informational only — context
  // injection is session-scoped, so association is optional.
  messageId: string | null;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  storagePath: string;
  extractedText: string | null;
  extractionStatus: ExtractionStatus;
  // SHA-256 of the uploaded bytes, taken on upload (ADR-077 §2). Null for an
  // upload written before hashes were taken; nothing is back-filled.
  sha256: string | null;
  // The upload in another session this one is a copy of, set when a handoff
  // carries documents (ADR-077 §3).
  handedOffFromUploadId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface NewSessionUpload {
  sessionId: string;
  messageId?: string | null;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  storagePath: string;
  extractedText: string | null;
  extractionStatus: ExtractionStatus;
  sha256?: string | null;
  handedOffFromUploadId?: string | null;
}

export const sumSessionUploadChars = (
  uploads: { extractedText: string | null }[],
): number => uploads.reduce((total, upload) => total + (upload.extractedText?.length ?? 0), 0);
