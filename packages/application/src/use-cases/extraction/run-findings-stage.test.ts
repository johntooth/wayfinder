import { describe, expect, it, vi } from "vitest";
import {
  domainError,
  err,
  ok,
  type AnalyseNodeConfig,
  type ExtractionDocument,
  type ExtractionFieldResult,
  type ExtractionRecord,
  type ExtractionRun,
  type NewFinding,
} from "@wayfinder/domain";
import { RunFindingsStage } from "./run-findings-stage";

const config: AnalyseNodeConfig = {
  fields: [
    {
      label: "Supplier",
      annotation: "Supplier (text)",
      instruction: "Legal name.",
      doneWhen: null,
    },
  ],
  rules: [{ id: "liability_cap", description: "Contains a liability cap", severity: "high" }],
  findings: { threshold: 0.5, minimumDocuments: 3 },
};

const run = {
  id: "run-1",
  flowVersionId: "version-1",
  nodeId: "node-1",
  stages: [
    {
      name: "findings",
      status: "running",
      ranAfterFailed: ["extract"],
      unitsDone: 0,
      unitsFailed: 0,
      unitsSkipped: 0,
    },
  ],
} as unknown as ExtractionRun;

const verdict = (value: string, quote: string): ExtractionFieldResult => ({
  key: "liability_cap",
  value,
  confidence: 0.9,
  rationale: "",
  sourceRef: { documentId: "d", locator: "Clause 9", quote, check: "holds" },
});

const documentFor = (
  id: string,
  status: ExtractionDocument["status"] = "complete",
  error: string | null = null,
): ExtractionDocument =>
  ({ id: `d-${id}`, runId: "run-1", filename: `${id}.pdf`, status, error }) as ExtractionDocument;

const recordFor = (id: string, value: string): ExtractionRecord => ({
  id: `rec-${id}`,
  label: id,
  fields: [verdict(value, `unique wording for ${id}`)],
  sourceDocumentIds: [`d-${id}`],
});

const names = ["a", "b", "c", "d"];

const build = (
  overrides: {
    config?: AnalyseNodeConfig;
    documents?: ExtractionDocument[];
    records?: ExtractionRecord[];
    text?: unknown;
    store?: unknown;
  } = {},
) => {
  const runs = {
    getRun: vi.fn(async () => ok(run)),
    listDocuments: vi.fn(async () =>
      ok(overrides.documents ?? names.map((name) => documentFor(name))),
    ),
    listRecords: vi.fn(async () =>
      ok(
        overrides.records ??
          names.map((name, index) => recordFor(name, index < 3 ? "fail" : "pass")),
      ),
    ),
  };
  const flowVersions = {
    getById: vi.fn(async () =>
      ok({ snapshot: { nodes: [{ id: "node-1", config: overrides.config ?? config }] } }),
    ),
  };
  const findings = {
    replaceForRun: vi.fn(async (_runId: string, written: NewFinding[]) => ok(written as never)),
    listByRun: vi.fn(),
  };
  const generateText = vi.fn(
    async () => overrides.text ?? ok({ text: "Three of four contracts omit a liability cap." }),
  );
  const stage = new RunFindingsStage(
    runs as never,
    flowVersions as never,
    findings as never,
    { generateText } as never,
  );
  return { stage, findings, generateText, runs };
};

describe("RunFindingsStage", () => {
  it("writes each detected finding with its statement, basis, records and coverage", async () => {
    const { stage, findings } = build({
      text: ok({
        text: "3 of 4 applicable documents (75%) fail the rule “Contains a liability cap”.",
      }),
    });

    const counts = await stage.handle(run);

    expect(counts.data).toEqual({ done: 1, failed: 0, skipped: 0 });
    const [runId, written] = findings.replaceForRun.mock.calls[0]!;
    expect(runId).toBe("run-1");
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({
      kind: "pattern",
      recordIds: ["rec-a", "rec-b", "rec-c"],
      statement: "3 of 4 applicable documents (75%) fail the rule “Contains a liability cap”.",
      computedBasis: { measure: "rule_failures", failing: 3, applicable: 4 },
      coverage: { documentsAnalysed: 4, excluded: [], ranAfterFailed: ["extract"] },
    });
  });

  it("hands the model the computed basis and asks only for a statement", async () => {
    const { stage, generateText } = build();

    await stage.handle(run);

    const call = generateText.mock.calls[0]![0] as {
      system: string;
      prompt: string;
      purpose: string;
    };
    expect(call.purpose).toBe("analyse-finding-statement");
    expect(call.prompt).toContain('"failing": 3');
    expect(call.prompt).toContain('"applicable": 4');
    expect(call.system).toMatch(/only the numbers/i);
  });

  it("uses its own wording when the model's statement introduces a number the basis lacks", async () => {
    const { stage, findings } = build({ text: ok({ text: "9 of 12 contracts omit a cap." }) });

    await stage.handle(run);

    expect((findings.replaceForRun.mock.calls[0]![1] as NewFinding[])[0]!.statement).toBe(
      "3 of 4 applicable documents (75%) fail the rule “Contains a liability cap”.",
    );
  });

  it("uses its own wording when the model fails", async () => {
    const { stage, findings } = build({ text: err(domainError("AI_PROVIDER_FAILED", "down")) });

    const counts = await stage.handle(run);

    expect(counts.data).toEqual({ done: 1, failed: 0, skipped: 0 });
    expect((findings.replaceForRun.mock.calls[0]![1] as NewFinding[])[0]!.statement).toContain(
      "3 of 4",
    );
  });

  it("says which documents were left out of what a finding is drawn from", async () => {
    const { stage, findings } = build({
      documents: [
        ...names.map((name) => documentFor(name)),
        documentFor("e", "unreadable", "No text found."),
      ],
    });

    await stage.handle(run);

    expect((findings.replaceForRun.mock.calls[0]![1] as NewFinding[])[0]!.coverage).toMatchObject({
      documentsAnalysed: 4,
      excluded: [{ documentId: "d-e", filename: "e.pdf", reason: "No text found." }],
    });
  });

  it("writes an empty set, clearing earlier findings, when nothing is found", async () => {
    const { stage, findings } = build({ records: names.map((name) => recordFor(name, "pass")) });

    const counts = await stage.handle(run);

    expect(counts.data).toEqual({ done: 0, failed: 0, skipped: 0 });
    expect(findings.replaceForRun).toHaveBeenCalledWith("run-1", []);
  });

  it("does nothing for a step that looks for no findings", async () => {
    const { stage, findings } = build({ config: { ...config, findings: undefined } });

    const counts = await stage.handle(run);

    expect(counts.data).toEqual({ done: 0, failed: 0, skipped: 0 });
    expect(findings.replaceForRun).not.toHaveBeenCalled();
  });

  it("leaves out records whose document was not analysed", async () => {
    const { stage, findings } = build({
      documents: names.map((name) =>
        documentFor(name, name === "a" || name === "b" ? "failed" : "complete", "boom"),
      ),
    });

    await stage.handle(run);

    expect(findings.replaceForRun).toHaveBeenCalledWith("run-1", []);
  });

  it("fails the stage when the findings cannot be written", async () => {
    const { stage, findings } = build();
    findings.replaceForRun.mockResolvedValueOnce(
      err(domainError("INFRASTRUCTURE_ERROR", "db down")) as never,
    );

    const counts = await stage.handle(run);

    expect(counts.error?.message).toBe("db down");
  });
});
