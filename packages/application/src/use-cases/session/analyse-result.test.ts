import { describe, expect, it, vi } from "vitest";
import {
  domainError,
  err,
  ok,
  type ExtractionDocument,
  type ExtractionFieldResult,
  type ExtractionRecord,
  type ExtractionRun,
  type Finding,
  type RunStatus,
  type SessionStepOutput,
} from "@wayfinder/domain";
import { GetAnalyseResult, OverrideVerdict } from "./analyse-result";

const config = {
  rules: [
    { id: "has_insurance", description: "Holds insurance.", severity: "high" },
    { id: "has_abn", description: "States an ABN.", severity: "low" },
  ],
  reviewThreshold: 0.8,
};

const runWith = (status: RunStatus = "complete"): ExtractionRun => ({
  id: "run-1",
  flowId: "flow-1",
  flowVersionId: "version-1",
  initiatedByUserId: "user-1",
  mode: "full",
  status,
  previewBoundary: 0,
  totalCount: 2,
  doneCount: 1,
  failedCount: 1,
  unreadableCount: 0,
  costUsd: 0,
  sessionId: "session-1",
  nodeId: "node-analyse",
  stages: [
    {
      name: "extract",
      status: "done",
      ranAfterFailed: false,
      unitsDone: 2,
      unitsFailed: 0,
      unitsSkipped: 0,
    },
  ],
  modelStamp: { model: "model-1", stagePromptDigests: {} },
});

const document = (
  id: string,
  status: ExtractionDocument["status"],
  error: string | null = null,
): ExtractionDocument => ({
  id,
  runId: "run-1",
  recordId: status === "complete" ? `rec-${id}` : null,
  filename: `${id}.pdf`,
  treePath: `${id}.pdf`,
  storageKey: `key-${id}`,
  mimeType: "application/pdf",
  status,
  attempts: 1,
  error,
});

const verdict = (
  key: string,
  value: string,
  confidence = 0.9,
  check: "holds" | "fails" = "holds",
): ExtractionFieldResult => ({
  key,
  value,
  confidence,
  rationale: `why ${key}`,
  sourceRef: { documentId: "d1", locator: "p1", quote: "q", check },
});

const record = (documentId: string, ...fields: ExtractionFieldResult[]): ExtractionRecord => ({
  id: `rec-${documentId}`,
  label: documentId,
  fields: [{ key: "supplier", value: "Acme", confidence: 0.9, rationale: "cover" }, ...fields],
  sourceDocumentIds: [documentId],
});

const stepOutput = (
  fields = [
    { key: "documents_analysed", label: "Documents analysed", type: "number" as const, value: "1" },
  ],
): SessionStepOutput =>
  ({
    id: "out-1",
    sessionId: "session-1",
    flowId: "flow-1",
    nodeId: "node-analyse",
    messageId: null,
    fields,
    createdAt: new Date(2026, 0, 1),
    updatedAt: new Date(2026, 0, 1),
  }) as SessionStepOutput;

const build = (
  options: {
    run?: ExtractionRun | null;
    records?: ExtractionRecord[];
    documents?: ExtractionDocument[];
    findings?: Finding[];
    config?: object;
    slotStatuses?: Array<{ key: string; label: string; state: string }>;
    withheld?: string[];
  } = {},
) => {
  let records = options.records ?? [
    record("d1", verdict("has_insurance", "pass"), verdict("has_abn", "fail", 0.5)),
  ];
  const runs = {
    findSessionRun: vi.fn(async () => ok(options.run === undefined ? runWith() : options.run)),
    listRecords: vi.fn(async () => ok(records)),
    listDocuments: vi.fn(async () =>
      ok(options.documents ?? [document("d1", "complete"), document("d2", "failed", "boom")]),
    ),
  };
  const flowVersions = {
    getById: vi.fn(async () =>
      ok({ snapshot: { nodes: [{ id: "node-analyse", type: "analyse", name: "A", config: options.config ?? config }] } }),
    ),
  };
  const editRecordField = {
    execute: vi.fn(async (input: { recordId: string; fieldKey: string; newValue: string }) => {
      records = records.map((item) =>
        item.id !== input.recordId
          ? item
          : {
              ...item,
              fields: item.fields.map((field) =>
                field.key === input.fieldKey
                  ? {
                      ...field,
                      value: input.newValue,
                      confidence: 1,
                      provenance: "human_corrected" as const,
                      sourceRef: undefined,
                    }
                  : field,
              ),
            },
      );
      return ok(undefined);
    }),
  };
  const sessionStepOutputs = {
    listBySession: vi.fn(async () => ok([stepOutput()])),
    updateFields: vi.fn(async () => ok(stepOutput())),
  };
  const evidenceTable = { write: vi.fn(async () => ok(undefined)) };
  const findings = { listByRun: vi.fn(async () => ok(options.findings ?? [])) };
  return {
    get: new GetAnalyseResult(
      runs as never,
      flowVersions as never,
      findings as never,
      { execute: vi.fn(async () => ok(options.slotStatuses ?? [])) } as never,
      { withheldSlots: vi.fn(async () => ok(new Set(options.withheld ?? []))) } as never,
    ),
    override: new OverrideVerdict(
      runs as never,
      flowVersions as never,
      editRecordField as never,
      sessionStepOutputs as never,
      evidenceTable as never,
    ),
    evidenceTable,
    runs,
    editRecordField,
    sessionStepOutputs,
  };
};

const finding: Finding = {
  id: "finding-1",
  runId: "run-1",
  kind: "pattern",
  statement: "2 of 3 documents fail the insurance rule.",
  recordIds: ["rec-d1"],
  evidence: [{ documentId: "d1", locator: "p1", quote: "No cover." }],
  computedBasis: { measure: "rule_failures", failing: 2, analysed: 3 },
  coverage: {
    documentsAnalysed: 1,
    excluded: [{ documentId: "d2", filename: "d2.pdf", reason: "boom" }],
    ranAfterFailed: false,
  },
  createdAt: new Date(2026, 0, 1),
  updatedAt: new Date(2026, 0, 1),
};

describe("GetAnalyseResult", () => {
  it("includes the run's findings, each with the records it spans and its coverage", async () => {
    const result = await build({ findings: [finding] }).get.execute({
      sessionId: "session-1",
      nodeId: "node-analyse",
    });

    expect(result.data!.findings).toEqual([{ ...finding, contributions: [] }]);
  });

  it("has no findings for a step that did not ask for them", async () => {
    const result = await build().get.execute({ sessionId: "session-1", nodeId: "node-analyse" });

    expect(result.data!.findings).toEqual([]);
  });

  it("reads each analysed document's verdicts beside the rule they answer, with what the reviewer needs", async () => {
    const result = await build().get.execute({ sessionId: "session-1", nodeId: "node-analyse" });

    expect(result.error).toBeUndefined();
    const [first] = result.data!.documents;
    expect(first).toMatchObject({ recordId: "rec-d1", documentId: "d1", filename: "d1.pdf" });
    expect(first!.verdicts).toEqual([
      expect.objectContaining({
        ruleId: "has_insurance",
        description: "Holds insurance.",
        severity: "high",
        verdict: "pass",
        confidence: 0.9,
        needsReview: false,
        humanCorrected: false,
      }),
      expect.objectContaining({
        ruleId: "has_abn",
        verdict: "fail",
        confidence: 0.5,
        needsReview: true,
      }),
    ]);
    expect(first!.extracted.map((field) => field.key)).toEqual(["supplier"]);
  });

  it("states the run, its stages, the model and the threshold used", async () => {
    const result = await build().get.execute({ sessionId: "session-1", nodeId: "node-analyse" });

    expect(result.data!.run).toMatchObject({
      id: "run-1",
      status: "complete",
      flowVersionId: "version-1",
    });
    expect(result.data!.run.stages).toHaveLength(1);
    expect(result.data!.run.modelStamp?.model).toBe("model-1");
    expect(result.data!.reviewThreshold).toBe(0.8);
  });

  it("lists documents the run could not analyse, with why", async () => {
    const result = await build().get.execute({ sessionId: "session-1", nodeId: "node-analyse" });

    expect(result.data!.excluded).toEqual([
      { documentId: "d2", filename: "d2.pdf", status: "failed", error: "boom" },
    ]);
  });

  it("keeps a corrected verdict's original on the view", async () => {
    const corrected: ExtractionFieldResult = {
      ...verdict("has_insurance", "fail", 1),
      provenance: "human_corrected",
      sourceRef: undefined,
      previous: {
        value: "pass",
        sourceRef: { documentId: "d1", locator: "p1", quote: "q", check: "holds" },
      },
    };
    const result = await build({
      records: [record("d1", corrected, verdict("has_abn", "pass"))],
    }).get.execute({
      sessionId: "session-1",
      nodeId: "node-analyse",
    });

    expect(result.data!.documents[0]!.verdicts[0]).toMatchObject({
      verdict: "fail",
      humanCorrected: true,
      needsReview: false,
      previous: { value: "pass" },
    });
  });

  it("says so when the step has not started a run", async () => {
    const result = await build({ run: null }).get.execute({
      sessionId: "session-1",
      nodeId: "node-analyse",
    });

    expect(result.error?.code).toBe("NOT_FOUND");
  });
});

describe("OverrideVerdict", () => {
  const input = {
    sessionId: "session-1",
    nodeId: "node-analyse",
    recordId: "rec-d1",
    ruleId: "has_abn",
    verdict: "pass",
    editorUserId: "user-2",
    editorLabel: "Dana Reviewer",
  };

  it("corrects the verdict through the audited record edit, so the original is kept", async () => {
    const deps = build();

    const result = await deps.override.execute(input);

    expect(result.error).toBeUndefined();
    expect(deps.editRecordField.execute).toHaveBeenCalledWith({
      recordId: "rec-d1",
      fieldKey: "has_abn",
      newValue: "pass",
      editorUserId: "user-2",
      editorLabel: "Dana Reviewer",
    });
  });

  it("accepts the verdict however it is cased and stores the canonical word", async () => {
    const deps = build();
    await deps.override.execute({ ...input, verdict: " N/A " });

    expect(deps.editRecordField.execute).toHaveBeenCalledWith(
      expect.objectContaining({ newValue: "na" }),
    );
  });

  it("refreshes the step output so what an approver reads matches the corrected verdicts", async () => {
    const deps = build();
    await deps.override.execute(input);

    expect(deps.sessionStepOutputs.updateFields).toHaveBeenCalledWith(
      "out-1",
      expect.arrayContaining([
        expect.objectContaining({ key: "has_abn", value: "pass 1, fail 0, partial 0, na 0" }),
      ]),
    );
  });

  it("rewrites the evidence table so the download shows the correction", async () => {
    const deps = build();
    await deps.override.execute(input);

    expect(deps.evidenceTable.write).toHaveBeenCalledWith(expect.objectContaining({ id: "run-1" }));
  });

  it("still records the correction when the evidence table cannot be rewritten", async () => {
    const deps = build();
    deps.evidenceTable.write.mockResolvedValueOnce(
      err(domainError("INFRASTRUCTURE_ERROR", "bucket down")),
    );

    const result = await deps.override.execute(input);

    expect(result.error).toBeUndefined();
  });

  it("refuses a word that is not a verdict", async () => {
    const deps = build();
    const result = await deps.override.execute({ ...input, verdict: "maybe" });

    expect(result.error?.code).toBe("VALIDATION_FAILED");
    expect(deps.editRecordField.execute).not.toHaveBeenCalled();
  });

  it("refuses a field that is not one of the step's rules, so an extracted value cannot be edited here", async () => {
    const deps = build();
    const result = await deps.override.execute({ ...input, ruleId: "supplier" });

    expect(result.error?.code).toBe("VALIDATION_FAILED");
    expect(deps.editRecordField.execute).not.toHaveBeenCalled();
  });

  it("refuses a record that is not part of this step's run", async () => {
    const deps = build();
    const result = await deps.override.execute({ ...input, recordId: "someone-elses" });

    expect(result.error?.code).toBe("NOT_FOUND");
    expect(deps.editRecordField.execute).not.toHaveBeenCalled();
  });

  it("refuses while the run is still going", async () => {
    const deps = build({ run: runWith("running") });
    const result = await deps.override.execute(input);

    expect(result.error?.code).toBe("VALIDATION_FAILED");
  });

  it("returns the edit's own error", async () => {
    const deps = build();
    deps.editRecordField.execute.mockResolvedValueOnce(
      err(domainError("INFRA_FAILURE", "db down")) as never,
    );

    const result = await deps.override.execute(input);

    expect(result.error?.code).toBe("INFRA_FAILURE");
    expect(deps.sessionStepOutputs.updateFields).not.toHaveBeenCalled();
  });
});

describe("GetAnalyseResult — a case's contributions", () => {
  const withSlots = { ...config, contributions: [{ slot: "legal" }, { slot: "finance" }] };
  const contributed = (id: string, slot: string, session: string): ExtractionDocument => ({
    ...document(id, "complete"),
    treePath: `contributions/${slot}/${session}/${id}.pdf`,
  });
  const statuses = [
    { key: "legal", label: "Legal review", state: "approved" },
    { key: "finance", label: "Finance", state: "missing" },
  ];

  it("reports each selected slot's documents separately, and lists a missing slot with none", async () => {
    const result = await build({
      config: withSlots,
      slotStatuses: statuses,
      documents: [contributed("d1", "legal", "s-legal"), document("d2", "failed", "boom")],
      records: [record("d1", verdict("has_insurance", "pass"))],
    }).get.execute({ sessionId: "session-1", nodeId: "node-analyse" });

    expect(result.data!.contributions).toEqual([
      {
        slot: "legal",
        label: "Legal review",
        state: "approved",
        sessionId: "s-legal",
        withheld: false,
        documents: [{ documentId: "d1", filename: "d1.pdf", analysed: true }],
      },
      { slot: "finance", label: "Finance", state: "missing", sessionId: null, withheld: false, documents: [] },
    ]);
  });

  it("marks a contribution withheld because it came from another organisation", async () => {
    const result = await build({
      config: withSlots,
      slotStatuses: [
        { key: "legal", label: "Legal review", state: "approved" },
        { key: "finance", label: "Finance", state: "approved" },
      ],
      withheld: ["legal"],
      documents: [contributed("d3", "finance", "s-finance")],
      records: [record("d3", verdict("has_insurance", "pass"))],
    }).get.execute({ sessionId: "session-1", nodeId: "node-analyse" });

    expect(result.data!.contributions.map((entry) => [entry.slot, entry.withheld, entry.documents.length])).toEqual([
      ["legal", true, 0],
      ["finance", false, 1],
    ]);
  });

  it("names the contribution each analysed document came from", async () => {
    const result = await build({
      config: withSlots,
      slotStatuses: statuses,
      documents: [contributed("d1", "legal", "s-legal")],
      records: [record("d1", verdict("has_insurance", "pass"))],
    }).get.execute({ sessionId: "session-1", nodeId: "node-analyse" });

    expect(result.data!.documents[0]).toMatchObject({ contribution: { slot: "legal", label: "Legal review", sessionId: "s-legal" } });
  });

  it("names every contribution a finding's records came from", async () => {
    const spanning = { ...finding, recordIds: ["rec-d1", "rec-d3"] };
    const result = await build({
      config: withSlots,
      slotStatuses: [{ key: "legal", label: "Legal review", state: "approved" }, { key: "finance", label: "Finance", state: "approved" }],
      documents: [contributed("d1", "legal", "s-legal"), contributed("d3", "finance", "s-finance")],
      records: [record("d1", verdict("has_insurance", "pass")), record("d3", verdict("has_insurance", "fail"))],
      findings: [spanning],
    }).get.execute({ sessionId: "session-1", nodeId: "node-analyse" });

    expect(result.data!.findings[0]!.contributions).toEqual([
      { slot: "legal", label: "Legal review", sessionId: "s-legal" },
      { slot: "finance", label: "Finance", sessionId: "s-finance" },
    ]);
  });

  it("reports no contributions for a step that reads none", async () => {
    const result = await build({ findings: [finding] }).get.execute({ sessionId: "session-1", nodeId: "node-analyse" });

    expect(result.data!.contributions).toEqual([]);
    expect(result.data!.findings[0]!.contributions).toEqual([]);
  });
});
