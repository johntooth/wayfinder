import {
  MAX_FINDINGS_PER_RUN,
  analyseExtractionSchema,
  type AnalyseNodeConfig,
} from "@wayfinder/domain";
import type { AdjudicateRun } from "./adjudicate-run";
import type { WriteEvidenceTable } from "../session/write-evidence-table";
import type { RunFindingsStage } from "./run-findings-stage";
import type { SessionRunSupport } from "./session-run-stages";

// What the batch engine needs to run an analyse step's session runs: how to read
// the step's extraction schema, the `adjudicate` stage and the evidence table
// the `summary` stage writes, and the `findings` stage a step declares only when
// it asks for findings.
export const analyseSessionRunSupport = (
  adjudicate: Pick<AdjudicateRun, "handle">,
  evidenceTable: Pick<WriteEvidenceTable, "handle">,
  findings: Pick<RunFindingsStage, "handle">,
): SessionRunSupport => ({
  resolveSchema: (node) => analyseExtractionSchema(node.config as AnalyseNodeConfig),
  summary: (run) => evidenceTable.handle(run),
  stageHandlers: {
    adjudicate: {
      run: (run) => adjudicate.handle(run),
      // One model call per document, judged whole.
      estimateCalls: (documentCount) => documentCount,
    },
    findings: {
      run: (run) => findings.handle(run),
      // One model call per finding worded; the count is unknown until detection
      // runs, so the budget assumes the most a run can produce.
      estimateCalls: () => MAX_FINDINGS_PER_RUN,
    },
  },
});
