import { analyseExtractionSchema, type AnalyseNodeConfig } from "@wayfinder/domain";
import type { AdjudicateRun } from "./adjudicate-run";
import type { SessionRunSupport } from "./session-run-stages";

// What the batch engine needs to run an analyse step's session runs: how to read
// the step's extraction schema, and the `adjudicate` stage. The findings stage
// joins here when it exists.
export const analyseSessionRunSupport = (adjudicate: Pick<AdjudicateRun, "handle">): SessionRunSupport => ({
  resolveSchema: (node) => analyseExtractionSchema(node.config as AnalyseNodeConfig),
  stageHandlers: {
    adjudicate: {
      run: (run) => adjudicate.handle(run),
      // One model call per document, judged whole.
      estimateCalls: (documentCount) => documentCount,
    },
  },
});
