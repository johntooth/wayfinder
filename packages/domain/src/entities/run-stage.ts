// The stages of a session run (ADR-072 §3). A guided session's analysis is a
// pipeline with one declared stage after another; each stage's status lives on
// the run so a reader can see where it stopped and what ran after a failure.
export const RUN_STAGE_ORDER = ["extract", "adjudicate", "findings", "summary"] as const;

export type RunStageName = (typeof RUN_STAGE_ORDER)[number];

export type RunStageStatus = "pending" | "running" | "done" | "failed";

export interface RunStage {
  name: RunStageName;
  status: RunStageStatus;
  // The earlier stages that ended with a failed unit when this one began. A
  // failed document never stops a later stage; this is how the result says so.
  ranAfterFailed: RunStageName[];
  unitsDone: number;
  unitsFailed: number;
  // Units whose receipt matched, so no work was done for them (ADR-072 §4).
  unitsSkipped: number;
}

export interface StageCounts {
  done: number;
  failed: number;
  skipped: number;
}

// What produced a run, recorded beside its flow version so results stay
// comparable across runs when the model changes (ADR-072 §5).
export interface ModelStamp {
  model: string;
  stagePromptDigests: Partial<Record<RunStageName, string>>;
}

const orderOf = (name: RunStageName): number => RUN_STAGE_ORDER.indexOf(name);

export const declareRunStages = (names: readonly RunStageName[]): RunStage[] =>
  [...names]
    .sort((first, second) => orderOf(first) - orderOf(second))
    .map((name) => ({
      name,
      status: "pending",
      ranAfterFailed: [],
      unitsDone: 0,
      unitsFailed: 0,
      unitsSkipped: 0,
    }));

const replaceStage = (
  stages: RunStage[],
  name: RunStageName,
  change: (stage: RunStage) => RunStage,
): RunStage[] => stages.map((stage) => (stage.name === name ? change(stage) : stage));

export const beginStage = (stages: RunStage[], name: RunStageName): RunStage[] => {
  const failedEarlier = stages
    .filter((stage) => orderOf(stage.name) < orderOf(name) && stage.status === "failed")
    .map((stage) => stage.name);
  return replaceStage(stages, name, (stage) => ({
    ...stage,
    status: "running",
    ranAfterFailed: failedEarlier,
  }));
};

export const finishStage = (
  stages: RunStage[],
  name: RunStageName,
  counts: StageCounts,
): RunStage[] =>
  replaceStage(stages, name, (stage) => ({
    ...stage,
    status: counts.failed > 0 ? "failed" : "done",
    unitsDone: counts.done,
    unitsFailed: counts.failed,
    unitsSkipped: counts.skipped,
  }));

// Adds to a running stage's skipped tally as units are skipped one at a time.
export const countSkippedUnit = (stages: RunStage[], name: RunStageName): RunStage[] =>
  replaceStage(stages, name, (stage) => ({ ...stage, unitsSkipped: stage.unitsSkipped + 1 }));
