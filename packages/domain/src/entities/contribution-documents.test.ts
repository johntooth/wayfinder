import { describe, expect, it } from "vitest";
import {
  contributionCoverageOf,
  latestContributionTo,
  contributionOfTreePath,
  contributionsOfRecord,
  contributionTreePath,
} from "./contribution-documents";
import type { SlotStatus } from "./contribution-slot";
import type { SessionHandoff } from "./session-handoff";

const status = (key: string, state: SlotStatus["state"] = "approved"): SlotStatus => ({
  key,
  label: key === "legal" ? "Legal review" : "Finance",
  required: true,
  state,
  decidedByUserId: null,
  declaredFields: [],
  fields: {},
});

describe("contribution tree paths", () => {
  it("carries the slot and the contributing session in the document's path", () => {
    const path = contributionTreePath("legal", "session-7", "contract.pdf");

    expect(path).toBe("contributions/legal/session-7/contract.pdf");
    expect(contributionOfTreePath(path)).toEqual({ slot: "legal", sessionId: "session-7" });
  });

  it("reads an ordinary upload's path as no contribution", () => {
    expect(contributionOfTreePath("contract.pdf")).toBeNull();
    expect(contributionOfTreePath("contributions/legal")).toBeNull();
  });
});

describe("contributionCoverageOf", () => {
  const documents = [
    { id: "d1", filename: "contract.pdf", treePath: contributionTreePath("legal", "s1", "contract.pdf") },
    { id: "d2", filename: "terms.pdf", treePath: contributionTreePath("legal", "s1", "terms.pdf") },
    { id: "d3", filename: "own.pdf", treePath: "own.pdf" },
  ];

  it("lists each selected slot's documents separately, and whether each was analysed", () => {
    const coverage = contributionCoverageOf(["legal"], [status("legal")], documents, new Set(["d1"]));

    expect(coverage).toEqual([
      {
        slot: "legal",
        label: "Legal review",
        state: "approved",
        sessionId: "s1",
        withheld: false,
        documents: [
          { documentId: "d1", filename: "contract.pdf", analysed: true },
          { documentId: "d2", filename: "terms.pdf", analysed: false },
        ],
      },
    ]);
  });

  it("lists a missing slot with no documents rather than leaving it out", () => {
    const coverage = contributionCoverageOf(["legal", "finance"], [status("legal"), status("finance", "missing")], documents, new Set());

    expect(coverage.find((entry) => entry.slot === "finance")).toEqual({
      slot: "finance",
      label: "Finance",
      state: "missing",
      sessionId: null,
      withheld: false,
      documents: [],
    });
  });

  it("marks a withheld slot, which supplied no documents to the run", () => {
    const coverage = contributionCoverageOf(["legal"], [status("legal")], [], new Set(), new Set(["legal"]));

    expect(coverage[0]).toMatchObject({ slot: "legal", state: "approved", withheld: true, documents: [] });
  });

  it("lists a slot no longer declared by its key", () => {
    expect(contributionCoverageOf(["gone"], [], [], new Set())).toEqual([
      { slot: "gone", label: "gone", state: "missing", sessionId: null, withheld: false, documents: [] },
    ]);
  });
});

describe("contributionsOfRecord", () => {
  it("names the contributions the documents behind a record came from, once each", () => {
    const documents = [
      { id: "d1", filename: "a", treePath: contributionTreePath("legal", "s1", "a") },
      { id: "d2", filename: "b", treePath: contributionTreePath("finance", "s2", "b") },
      { id: "d3", filename: "c", treePath: contributionTreePath("legal", "s1", "c") },
      { id: "d4", filename: "own", treePath: "own" },
    ];

    expect(contributionsOfRecord(["d1", "d2", "d3", "d4"], documents)).toEqual([
      { slot: "legal", sessionId: "s1" },
      { slot: "finance", sessionId: "s2" },
    ]);
  });
});

describe("latestContributionTo", () => {
  const handoff = (overrides: Partial<SessionHandoff>): SessionHandoff =>
    ({ toSessionId: "endpoint", slot: "legal", status: "completed", createdAt: new Date(0), ...overrides }) as SessionHandoff;

  it("picks the newest handoff that fills the slot, ignoring replaced and failed ones", () => {
    const rows = [
      handoff({ id: "old", createdAt: new Date(1) }),
      handoff({ id: "new", createdAt: new Date(2) }),
      handoff({ id: "replaced", status: "superseded", createdAt: new Date(3) }),
      handoff({ id: "failed", status: "failed", createdAt: new Date(4) }),
      handoff({ id: "other", slot: "finance", createdAt: new Date(5) }),
      handoff({ id: "elsewhere", toSessionId: "someone-else", createdAt: new Date(6) }),
    ];

    expect(latestContributionTo(rows, "endpoint", "legal")?.id).toBe("new");
  });

  it("is null when nothing fills the slot", () => {
    expect(latestContributionTo([], "endpoint", "legal")).toBeNull();
  });
});
