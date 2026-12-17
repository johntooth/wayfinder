import type { RunStageName } from "./run-stage";

// What decides that a (document, stage) unit need not run again: the document's
// content hash, the digest of that stage's config, and the model (ADR-072 §4).
export interface StageReceiptKey {
  sourceSha256: string;
  stage: RunStageName;
  stageConfigDigest: string;
  model: string;
}

// The record that a unit ran. `runId` and `documentId` point back at where its
// output lives, so a later run can carry that output over instead of redoing it.
export interface StageReceipt extends StageReceiptKey {
  id: string;
  runId: string;
  documentId: string;
  outputDigest: string | null;
  createdAt: Date;
}

export interface NewStageReceipt extends StageReceiptKey {
  runId: string;
  documentId: string;
  outputDigest: string | null;
}

export const receiptMatches = (receipt: StageReceiptKey, key: StageReceiptKey): boolean =>
  receipt.sourceSha256 === key.sourceSha256 &&
  receipt.stage === key.stage &&
  receipt.stageConfigDigest === key.stageConfigDigest &&
  receipt.model === key.model;
