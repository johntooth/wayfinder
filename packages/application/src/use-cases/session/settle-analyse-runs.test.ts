import { describe, expect, it, vi } from "vitest";
import {
  domainError,
  err,
  ok,
  type ExtractionFieldResult,
  type ExtractionRecord,
  type ExtractionRun,
  type PendingExtractionRun,
  type RunStatus,
} from "@wayfinder/domain";
import { SettleAnalyseRuns, type AnalyseStepResult } from "./settle-analyse-runs";

const rules = [
  { id: "has_insurance", description: "Holds insurance.", severity: "high" as const },
  { id: "has_abn", description: "States an ABN.", severity: "low" as const },
];

const pending = (runId = "run-1"): PendingExtractionRun => ({
  sessionId: "session-1",
  correlationId: runId,
  nodeId: "node-analyse",
  runId,
});

const runWith = (status: RunStatus, overrides: Partial<ExtractionRun> = {}): ExtractionRun => ({
  id: "run-1",
  flowId: "flow-1",
  flowVersionId: "version-1",
  initiatedByUserId: "user-1",
  mode: "full",
  status,
  previewBoundary: 0,
  totalCount: 3,
  doneCount: 3,
  failedCount: 0,
  unreadableCount: 0,
  costUsd: 0,
  sessionId: "session-1",
  nodeId: "node-analyse",
  ...overrides,
});

const verdict = (key: string, value: string, confidence = 0.9, check: "holds" | "fails" = "holds"): ExtractionFieldResult => ({
  key,
  value,
  confidence,
  rationale: "r",
  sourceRef: { documentId: "d", locator: "p", quote: "q", check },
});

const record = (id: string, ...fields: ExtractionFieldResult[]): ExtractionRecord => ({
  id,
  label: id,
  fields: [{ key: "supplier", value: "Acme", confidence: 0.9, rationale: "r" }, ...fields],
  sourceDocumentIds: [id],
});

const build = (options: {
  pending?: PendingExtractionRun[];
  runs?: Record<string, ExtractionRun>;
  records?: ExtractionRecord[];
  reviewThreshold?: number;
  applyError?: boolean;
}) => {
  const applied: AnalyseStepResult[] = [];
  const runs = {
    getRun: vi.fn(async (id: string) => ok((options.runs ?? { "run-1": runWith("complete") })[id]!)),
    listRecords: vi.fn(async () => ok(options.records ?? [])),
  };
  const flowVersions = {
    getById: vi.fn(async () =>
      ok({
        snapshot: {
          nodes: [{ id: "node-analyse", type: "analyse", name: "Analyse", config: { rules, reviewThreshold: options.reviewThreshold } }],
        },
      }),
    ),
  };
  const useCase = new SettleAnalyseRuns({
    source: { listPendingExtractionRuns: vi.fn(async () => ok(options.pending ?? [pending()])) },
    runs: runs as never,
    flowVersions: flowVersions as never,
    apply: async (result) => {
      applied.push(result);
      if (options.applyError) throw new Error("boom");
    },
  });
  return { useCase, applied, runs };
};

describe("SettleAnalyseRuns", () => {
  it("leaves a run that is still going alone", async () => {
    const deps = build({ runs: { "run-1": runWith("running") } });

    const result = await deps.useCase.execute({ limit: 10 });

    expect(result.data).toEqual({ checked: 1, settled: 0 });
    expect(deps.applied).toEqual([]);
  });

  it("leaves a paused run alone, since it is waiting for a person to resume it", async () => {
    const deps = build({ runs: { "run-1": runWith("paused_cap") } });

    const result = await deps.useCase.execute({ limit: 10 });

    expect(result.data).toEqual({ checked: 1, settled: 0 });
  });

  it("resumes the session with the counts and a tally per rule when the run completes", async () => {
    const deps = build({
      records: [
        record("d1", verdict("has_insurance", "pass"), verdict("has_abn", "fail")),
        record("d2", verdict("has_insurance", "pass"), verdict("has_abn", "partial")),
        record("d3", verdict("has_insurance", "na"), verdict("has_abn", "fail")),
      ],
    });

    const result = await deps.useCase.execute({ limit: 10 });

    expect(result.data).toEqual({ checked: 1, settled: 1 });
    const [applied] = deps.applied;
    expect(applied).toMatchObject({ sessionId: "session-1", correlationId: "run-1", nodeId: "node-analyse", status: "completed" });
    const byKey = Object.fromEntries(applied!.stepFields!.map((field) => [field.key, field.value]));
    expect(byKey.documents_analysed).toBe("3");
    expect(byKey.has_insurance).toBe("pass 2, fail 0, partial 0, na 1");
    expect(byKey.has_abn).toBe("pass 0, fail 2, partial 1, na 0");
  });

  it("counts the verdicts a reviewer should look at, using the node's threshold", async () => {
    const deps = build({
      reviewThreshold: 0.8,
      records: [
        record("d1", verdict("has_insurance", "pass", 0.9), verdict("has_abn", "pass", 0.7)),
        record("d2", verdict("has_insurance", "pass", 0.9, "fails"), verdict("has_abn", "pass", 0.95)),
        record("d3", verdict("has_insurance", "partial"), verdict("has_abn", "na", 0.9)),
      ],
    });

    await deps.useCase.execute({ limit: 10 });

    const fields = Object.fromEntries(deps.applied[0]!.stepFields!.map((field) => [field.key, field.value]));
    expect(fields.needs_review).toBe("3");
  });

  it("says how many documents could not be analysed when the run finished partially", async () => {
    const deps = build({
      runs: { "run-1": runWith("partial", { failedCount: 1, unreadableCount: 1 }) },
      records: [record("d1", verdict("has_insurance", "pass"), verdict("has_abn", "pass"))],
    });

    await deps.useCase.execute({ limit: 10 });

    expect(deps.applied[0]).toMatchObject({ status: "completed" });
    expect(deps.applied[0]!.message).toContain("2");
  });

  it("names a single excluded document in the singular", async () => {
    const deps = build({
      runs: { "run-1": runWith("partial", { failedCount: 1 }) },
      records: [record("d1", verdict("has_insurance", "pass"), verdict("has_abn", "pass"))],
    });

    await deps.useCase.execute({ limit: 10 });

    expect(deps.applied[0]!.message).toBe("1 document could not be analysed");
  });

  it("fails the step when no document could be analysed", async () => {
    const deps = build({ runs: { "run-1": runWith("partial", { failedCount: 3 }) }, records: [record("d1")] });

    await deps.useCase.execute({ limit: 10 });

    expect(deps.applied[0]).toMatchObject({ status: "failed" });
    expect(deps.applied[0]!.message).toMatch(/no document/i);
  });

  it("fails the step when the run was cancelled", async () => {
    const deps = build({ runs: { "run-1": runWith("cancelled") } });

    await deps.useCase.execute({ limit: 10 });

    expect(deps.applied[0]).toMatchObject({ status: "failed" });
    expect(deps.applied[0]!.message).toMatch(/cancel/i);
  });

  it("carries on with the next waiting run when one cannot be read", async () => {
    const deps = build({
      pending: [pending("missing"), pending("run-1")],
      records: [record("d1", verdict("has_insurance", "pass"), verdict("has_abn", "pass"))],
    });
    deps.runs.getRun.mockImplementationOnce(async () => err(domainError("NOT_FOUND", "gone")) as never);

    const result = await deps.useCase.execute({ limit: 10 });

    expect(result.data).toEqual({ checked: 2, settled: 1 });
  });

  it("returns the source's error when waiting runs cannot be listed", async () => {
    const useCase = new SettleAnalyseRuns({
      source: { listPendingExtractionRuns: async () => err(domainError("INFRA_FAILURE", "db down")) },
      runs: {} as never,
      flowVersions: {} as never,
      apply: async () => undefined,
    });

    expect((await useCase.execute({ limit: 10 })).error?.code).toBe("INFRA_FAILURE");
  });
});
