import { describe, expect, it, vi } from "vitest";
import {
  MAX_FINDINGS_PER_RUN,
  ok,
  type ExtractionRun,
  type FlowSnapshotNode,
} from "@wayfinder/domain";
import { analyseSessionRunSupport } from "./analyse-session-run-support";

const node = (config: Record<string, unknown>): FlowSnapshotNode => ({
  id: "n",
  type: "analyse",
  name: "Analyse",
  colour: null,
  positionX: 0,
  positionY: 0,
  config,
});

describe("analyseSessionRunSupport", () => {
  const adjudicate = { handle: vi.fn(async () => ok({ done: 2, failed: 0, skipped: 0 })) };
  const evidenceTable = { handle: vi.fn(async () => ok({ done: 1, failed: 0, skipped: 0 })) };
  const findings = { handle: vi.fn(async () => ok({ done: 3, failed: 0, skipped: 0 })) };
  const support = analyseSessionRunSupport(
    adjudicate as never,
    evidenceTable as never,
    findings as never,
  );

  it("reads a step's extraction schema from its fields", () => {
    const schema = support.resolveSchema(
      node({
        fields: [
          {
            label: "Supplier",
            annotation: "Supplier (text)",
            instruction: "Name.",
            doneWhen: null,
          },
        ],
        rules: [{ id: "r", description: "d", severity: "low" }],
      }),
    );
    expect(schema.data?.fields.map((field) => field.field.key)).toEqual(["supplier"]);
  });

  it("refuses a step that cannot form a schema", () => {
    expect(support.resolveSchema(node({})).error?.code).toBe("VALIDATION_FAILED");
  });

  it("supplies the adjudicate stage, which asks the model once per document", async () => {
    const stage = support.stageHandlers!.adjudicate!;

    expect(stage.estimateCalls(7)).toBe(7);
    expect(await stage.run({ id: "run-1" } as ExtractionRun)).toEqual(
      ok({ done: 2, failed: 0, skipped: 0 }),
    );
    expect(adjudicate.handle).toHaveBeenCalledWith({ id: "run-1" });
  });

  it("supplies the findings stage, budgeted at the most findings a run can word", async () => {
    const stage = support.stageHandlers!.findings!;

    expect(stage.estimateCalls(7)).toBe(MAX_FINDINGS_PER_RUN);
    expect(await stage.run({ id: "run-1" } as ExtractionRun)).toEqual(
      ok({ done: 3, failed: 0, skipped: 0 }),
    );
    expect(findings.handle).toHaveBeenCalledWith({ id: "run-1" });
  });

  it("writes the evidence table as the summary stage's work", async () => {
    expect(await support.summary!({ id: "run-1" } as ExtractionRun)).toEqual(
      ok({ done: 1, failed: 0, skipped: 0 }),
    );
    expect(evidenceTable.handle).toHaveBeenCalledWith({ id: "run-1" });
  });
});
