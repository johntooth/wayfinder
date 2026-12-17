import { analyseExtractionSchema, type AnalyseNodeConfig } from "@wayfinder/domain";
import type { AdjudicateRun } from "./adjudicate-run";
import type { WriteEvidenceTable } from "../session/write-evidence-table";
import type { SessionRunSupport } from "./session-run-stages";

// What the batch engine needs to run an analyse step's session runs: how to read
// the step's extraction schema, the `adjudicate` stage and the evidence table
// the `summary` stage writes. The findings stage joins here when it exists.
export const analyseSessionRunSupport = (
  adjudicate: Pick<AdjudicateRun, "handle">,
  evidenceTable: Pick<WriteEvidenceTable, "handle">,
): SessionRunSupport => ({
  resolveSchema: (node) => analyseExtractionSchema(node.config as AnalyseNodeConfig),
  summary: (run) => evidenceTable.handle(run),
  stageHandlers: {
    adjudicate: {
      run: (run) => adjudicate.handle(run),
      // One model call per document, judged whole.
      estimateCalls: (documentCount) => documentCount,
    },
  },
});
