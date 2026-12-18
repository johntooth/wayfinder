import type { SlotState, SlotStatus } from "./contribution-slot";
import type { SessionHandoff } from "./session-handoff";

// Where an analysed document came from travels in its tree path, which the run
// already stores per document, so a case-wide analysis needs no new column
// (ADR-076, ADR-072 consequences). An upload of the analysing session keeps its
// plain filename.
const CONTRIBUTION_ROOT = "contributions";

export interface ContributionOrigin {
  slot: string;
  sessionId: string;
}

export const contributionTreePath = (slot: string, sessionId: string, filename: string): string =>
  `${CONTRIBUTION_ROOT}/${slot}/${sessionId}/${filename}`;

export const contributionOfTreePath = (treePath: string): ContributionOrigin | null => {
  const [root, slot, sessionId, ...rest] = treePath.split("/");
  if (root !== CONTRIBUTION_ROOT || !slot || !sessionId || rest.length === 0) return null;
  return { slot, sessionId };
};

// The handoff that currently fills a slot of a session: its newest one that was
// neither replaced nor failed.
export const latestContributionTo = (
  handoffs: readonly SessionHandoff[],
  sessionId: string,
  slot: string,
): SessionHandoff | null =>
  handoffs
    .filter(
      (handoff) =>
        handoff.toSessionId === sessionId &&
        handoff.slot === slot &&
        handoff.status !== "superseded" &&
        handoff.status !== "failed",
    )
    .sort((first, second) => second.createdAt.getTime() - first.createdAt.getTime())[0] ?? null;

interface RunDocument {
  id: string;
  filename: string;
  treePath: string;
}

export interface ContributionCoverage {
  slot: string;
  label: string;
  state: SlotState;
  sessionId: string | null;
  // The contribution is in another organisation whose acceptance does not allow
  // a case-wide analysis, so its documents were not read (ADR-075 §6).
  withheld: boolean;
  documents: Array<{ documentId: string; filename: string; analysed: boolean }>;
}

// Coverage for a case-wide analysis: one entry per slot the step reads, with the
// documents it supplied. A slot that supplied nothing is listed with none, so a
// pattern over a partial case says so (ADR-074 §4).
export const contributionCoverageOf = (
  slots: readonly string[],
  statuses: readonly SlotStatus[],
  documents: readonly RunDocument[],
  analysedDocumentIds: ReadonlySet<string>,
  withheldSlots: ReadonlySet<string> = new Set(),
): ContributionCoverage[] =>
  slots.map((slot) => {
    const status = statuses.find((candidate) => candidate.key === slot);
    const supplied = documents.filter((document) => contributionOfTreePath(document.treePath)?.slot === slot);
    const origin = supplied[0] ? contributionOfTreePath(supplied[0].treePath) : null;
    return {
      slot,
      label: status?.label ?? slot,
      state: status?.state ?? "missing",
      sessionId: origin?.sessionId ?? null,
      withheld: withheldSlots.has(slot),
      documents: supplied.map((document) => ({
        documentId: document.id,
        filename: document.filename,
        analysed: analysedDocumentIds.has(document.id),
      })),
    };
  });

// The contributions behind a record, so a finding that spans records can name
// each contribution it drew on.
export const contributionsOfRecord = (
  sourceDocumentIds: readonly string[],
  documents: readonly RunDocument[],
): ContributionOrigin[] => {
  const origins: ContributionOrigin[] = [];
  for (const id of sourceDocumentIds) {
    const document = documents.find((candidate) => candidate.id === id);
    const origin = document ? contributionOfTreePath(document.treePath) : null;
    if (origin && !origins.some((known) => known.slot === origin.slot && known.sessionId === origin.sessionId)) {
      origins.push(origin);
    }
  }
  return origins;
};
