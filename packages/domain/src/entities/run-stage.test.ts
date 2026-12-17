import { describe, expect, it } from "vitest";
import {
  beginStage,
  declareRunStages,
  finishStage,
  RUN_STAGE_ORDER,
  type RunStage,
} from "./run-stage";

const stageNamed = (stages: RunStage[], name: string): RunStage =>
  stages.find((stage) => stage.name === name)!;

describe("declareRunStages", () => {
  it("lists the declared stages in pipeline order, all pending", () => {
    const stages = declareRunStages(["summary", "extract"]);

    expect(stages.map((stage) => stage.name)).toEqual(["extract", "summary"]);
    expect(stages.every((stage) => stage.status === "pending")).toBe(true);
    expect(stages.every((stage) => stage.ranAfterFailed.length === 0)).toBe(true);
  });

  it("keeps the whole pipeline order available to callers", () => {
    expect(RUN_STAGE_ORDER).toEqual(["extract", "adjudicate", "findings", "summary"]);
  });
});

describe("beginStage and finishStage", () => {
  it("moves a stage to running, then to done when no unit failed", () => {
    const begun = beginStage(declareRunStages(["extract", "summary"]), "extract");
    expect(stageNamed(begun, "extract").status).toBe("running");

    const finished = finishStage(begun, "extract", { done: 3, failed: 0, skipped: 1 });

    expect(stageNamed(finished, "extract")).toMatchObject({
      status: "done",
      unitsDone: 3,
      unitsFailed: 0,
      unitsSkipped: 1,
    });
  });

  it("labels a stage failed when any unit failed, without stopping later stages", () => {
    let stages = declareRunStages(["extract", "summary"]);
    stages = finishStage(beginStage(stages, "extract"), "extract", { done: 2, failed: 1, skipped: 0 });

    expect(stageNamed(stages, "extract").status).toBe("failed");

    const summary = beginStage(stages, "summary");

    expect(stageNamed(summary, "summary").status).toBe("running");
    expect(stageNamed(summary, "summary").ranAfterFailed).toEqual(["extract"]);
  });

  it("records nothing as ranAfterFailed when every earlier stage was clean", () => {
    let stages = declareRunStages(["extract", "summary"]);
    stages = finishStage(beginStage(stages, "extract"), "extract", { done: 2, failed: 0, skipped: 0 });

    const summary = beginStage(stages, "summary");

    expect(stageNamed(summary, "summary").ranAfterFailed).toEqual([]);
  });

  it("leaves a stage that was never declared alone", () => {
    const stages = declareRunStages(["extract"]);

    expect(beginStage(stages, "findings")).toEqual(stages);
    expect(finishStage(stages, "findings", { done: 1, failed: 0, skipped: 0 })).toEqual(stages);
  });
});
