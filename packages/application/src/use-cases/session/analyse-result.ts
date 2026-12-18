import {
  analyseContributionsOf,
  analyseRulesOf,
  contributionCoverageOf,
  contributionOfTreePath,
  contributionsOfRecord,
  domainError,
  err,
  isTerminalRun,
  needsReview,
  ok,
  parseVerdict,
  reviewThresholdOf,
  type AnalyseNodeConfig,
  type AnalyseRule,
  type ExtractionDocument,
  type ExtractionFieldResult,
  type ContributionCoverage,
  type ExtractionRun,
  type Finding,
  type FieldSourceRef,
  type IExtractionRunRepository,
  type IFindingRepository,
  type IFlowVersionRepository,
  type ISessionStepOutputRepository,
  type PreviousFieldFinding,
  type Result,
  type RuleSeverity,
  type SlotStatus,
  type Verdict,
} from "@wayfinder/domain";
import type { EditRecordField } from "../extraction/edit-record-field";
import type { WriteEvidenceTable } from "./write-evidence-table";
import { buildAnalyseStepOutput } from "./analyse-step-output";
import type { WithholdCrossOrganisationContributions } from "./withhold-cross-organisation-contributions";

export interface AnalyseVerdictView {
  ruleId: string;
  description: string;
  severity: RuleSeverity;
  verdict: Verdict | null;
  confidence: number;
  rationale: string;
  sourceRef?: FieldSourceRef;
  // What a person's correction replaced, so the original finding stays visible.
  previous?: PreviousFieldFinding;
  humanCorrected: boolean;
  needsReview: boolean;
}

// Where a case-wide analysis's document or finding came from: the slot and the
// session that filled it (ADR-076).
export interface ContributionView {
  slot: string;
  label: string;
  sessionId: string;
}

export type AnalyseFindingView = Finding & { contributions: ContributionView[] };

export interface AnalyseDocumentView {
  recordId: string;
  documentId: string;
  filename: string;
  // Null for a document of the analysing session's own.
  contribution: ContributionView | null;
  extracted: ExtractionFieldResult[];
  verdicts: AnalyseVerdictView[];
}

export interface AnalyseExcludedDocument {
  documentId: string;
  filename: string;
  status: ExtractionDocument["status"];
  error: string | null;
}

export interface AnalyseResult {
  run: Pick<
    ExtractionRun,
    | "id"
    | "status"
    | "flowVersionId"
    | "stages"
    | "modelStamp"
    | "doneCount"
    | "failedCount"
    | "unreadableCount"
  >;
  rules: AnalyseRule[];
  reviewThreshold: number;
  documents: AnalyseDocumentView[];
  // Coverage: the documents that were not analysed, and why.
  excluded: AnalyseExcludedDocument[];
  // Coverage by contribution: each slot the step reads and the documents it
  // supplied, a missing slot included with none.
  contributions: ContributionCoverage[];
  // What holds across documents, computed rather than judged (ADR-074).
  findings: AnalyseFindingView[];
}

export interface AnalyseStepRef {
  sessionId: string;
  nodeId: string;
}

const configOf = async (
  flowVersions: Pick<IFlowVersionRepository, "getById">,
  run: ExtractionRun,
): Promise<Result<AnalyseNodeConfig>> => {
  if (run.flowVersionId === null || run.nodeId == null) {
    return err(domainError("VALIDATION_FAILED", "This run is not pinned to an analyse step."));
  }
  const version = await flowVersions.getById(run.flowVersionId);
  if (version.error) return version;
  const node = version.data?.snapshot.nodes.find((candidate) => candidate.id === run.nodeId);
  if (!node)
    return err(domainError("NOT_FOUND", "The step this run serves is not in its pinned version."));
  return ok(node.config as AnalyseNodeConfig);
};

const findRun = async (
  runs: Pick<IExtractionRunRepository, "findSessionRun">,
  step: AnalyseStepRef,
): Promise<Result<ExtractionRun>> => {
  const run = await runs.findSessionRun(step.sessionId, step.nodeId);
  if (run.error) return run;
  if (!run.data) return err(domainError("NOT_FOUND", "This step has not started an analysis."));
  return ok(run.data);
};

// What an analyse step's reviewer sees: each document's verdicts beside the rule
// they answer, the run that produced them, and which documents were left out.
export class GetAnalyseResult {
  constructor(
    private readonly runs: Pick<
      IExtractionRunRepository,
      "findSessionRun" | "listRecords" | "listDocuments"
    >,
    private readonly flowVersions: Pick<IFlowVersionRepository, "getById">,
    private readonly findings: Pick<IFindingRepository, "listByRun">,
    // Absent where a result is read without a case behind it.
    private readonly slotStatuses?: { execute(sessionId: string): Promise<Result<SlotStatus[]>> },
    private readonly withholding?: Pick<WithholdCrossOrganisationContributions, "withheldSlots">,
  ) {}

  async execute(step: AnalyseStepRef): Promise<Result<AnalyseResult>> {
    const run = await findRun(this.runs, step);
    if (run.error) return run;
    return this.forRun(run.data);
  }

  async forRun(run: ExtractionRun): Promise<Result<AnalyseResult>> {
    const config = await configOf(this.flowVersions, run);
    if (config.error) return config;
    const records = await this.runs.listRecords(run.id);
    if (records.error) return records;
    const documents = await this.runs.listDocuments(run.id);
    if (documents.error) return documents;
    const findings = await this.findings.listByRun(run.id);
    if (findings.error) return findings;

    const sources = analyseContributionsOf(config.data);
    const statuses =
      sources.length > 0 && this.slotStatuses && run.sessionId
        ? await this.slotStatuses.execute(run.sessionId)
        : ok<SlotStatus[]>([]);
    if (statuses.error) return statuses;
    const withheld =
      sources.length > 0 && this.withholding && run.sessionId
        ? await this.withholding.withheldSlots({ sessionId: run.sessionId, slots: sources.map((source) => source.slot) })
        : ok<ReadonlySet<string>>(new Set());
    if (withheld.error) return withheld;
    const labelOf = (slot: string) => statuses.data.find((status) => status.key === slot)?.label ?? slot;
    const viewOf = (origin: { slot: string; sessionId: string }): ContributionView => ({
      slot: origin.slot,
      label: labelOf(origin.slot),
      sessionId: origin.sessionId,
    });

    const originOf = (treePath: string): ContributionView | null => {
      const origin = contributionOfTreePath(treePath);
      return origin ? viewOf(origin) : null;
    };

    const rules = analyseRulesOf(config.data);
    const threshold = reviewThresholdOf(config.data);
    const isVerdict = (key: string) => rules.some((rule) => rule.id === key);
    const analysedIds = new Set<string>();

    const views = records.data.flatMap((record): AnalyseDocumentView[] => {
      const documentId = record.sourceDocumentIds[0];
      const document = documents.data.find((candidate) => candidate.id === documentId);
      if (!document || !record.fields.some((field) => isVerdict(field.key))) return [];
      analysedIds.add(document.id);
      return [
        {
          recordId: record.id,
          documentId: document.id,
          filename: document.filename,
          contribution: originOf(document.treePath),
          extracted: record.fields.filter((field) => !isVerdict(field.key)),
          verdicts: rules.flatMap((rule): AnalyseVerdictView[] => {
            const field = record.fields.find((candidate) => candidate.key === rule.id);
            return field ? [this.viewOf(rule, field, threshold)] : [];
          }),
        },
      ];
    });

    return ok({
      run: {
        id: run.id,
        status: run.status,
        flowVersionId: run.flowVersionId,
        stages: run.stages,
        modelStamp: run.modelStamp,
        doneCount: run.doneCount,
        failedCount: run.failedCount,
        unreadableCount: run.unreadableCount,
      },
      rules,
      reviewThreshold: threshold,
      documents: views,
      excluded: documents.data
        .filter((document) => !analysedIds.has(document.id))
        .map((document) => ({
          documentId: document.id,
          filename: document.filename,
          status: document.status,
          error: document.error,
        })),
      contributions: contributionCoverageOf(
        sources.map((source) => source.slot),
        statuses.data,
        documents.data,
        analysedIds,
        withheld.data,
      ),
      findings: findings.data.map((finding) => ({
        ...finding,
        contributions: contributionsOfRecord(
          records.data.filter((record) => finding.recordIds.includes(record.id)).flatMap((record) => record.sourceDocumentIds),
          documents.data,
        ).map(viewOf),
      })),
    });
  }

  private viewOf(
    rule: AnalyseRule,
    field: ExtractionFieldResult,
    threshold: number,
  ): AnalyseVerdictView {
    return {
      ruleId: rule.id,
      description: rule.description,
      severity: rule.severity,
      verdict: parseVerdict(field.value),
      confidence: field.confidence,
      rationale: field.rationale,
      ...(field.sourceRef ? { sourceRef: field.sourceRef } : {}),
      ...(field.previous ? { previous: field.previous } : {}),
      humanCorrected: field.provenance === "human_corrected",
      needsReview: needsReview(field, threshold),
    };
  }
}

export interface OverrideVerdictInput extends AnalyseStepRef {
  recordId: string;
  ruleId: string;
  verdict: string;
  editorUserId: string;
  editorLabel: string;
}

// A reviewer's correction of one verdict. It goes through the audited record
// edit, so the AI's original verdict, passage and derivation stay in `previous`
// (ADR-073 §5), and then the step output is rebuilt so what a later approval
// reads matches the corrected verdicts.
export class OverrideVerdict {
  constructor(
    private readonly runs: Pick<IExtractionRunRepository, "findSessionRun" | "listRecords">,
    private readonly flowVersions: Pick<IFlowVersionRepository, "getById">,
    private readonly editRecordField: Pick<EditRecordField, "execute">,
    private readonly sessionStepOutputs: Pick<
      ISessionStepOutputRepository,
      "listBySession" | "updateFields"
    >,
    private readonly evidenceTable?: Pick<WriteEvidenceTable, "write">,
  ) {}

  async execute(input: OverrideVerdictInput): Promise<Result<void>> {
    const verdict = parseVerdict(input.verdict);
    if (!verdict) {
      return err(
        domainError(
          "VALIDATION_FAILED",
          `"${input.verdict}" is not a verdict. Use pass, fail, partial or na.`,
        ),
      );
    }

    const run = await findRun(this.runs, input);
    if (run.error) return run;
    if (!isTerminalRun(run.data)) {
      return err(
        domainError(
          "VALIDATION_FAILED",
          "The analysis is still running; verdicts can be corrected once it finishes.",
        ),
      );
    }
    const config = await configOf(this.flowVersions, run.data);
    if (config.error) return config;
    if (!analyseRulesOf(config.data).some((rule) => rule.id === input.ruleId)) {
      return err(
        domainError("VALIDATION_FAILED", `"${input.ruleId}" is not one of this step's rules.`),
      );
    }

    const before = await this.runs.listRecords(run.data.id);
    if (before.error) return before;
    if (!before.data.some((record) => record.id === input.recordId)) {
      return err(domainError("NOT_FOUND", "That document is not part of this step's analysis."));
    }

    const edited = await this.editRecordField.execute({
      recordId: input.recordId,
      fieldKey: input.ruleId,
      newValue: verdict,
      editorUserId: input.editorUserId,
      editorLabel: input.editorLabel,
    });
    if (edited.error) return edited;

    const refreshed = await this.refreshStepOutput(input, run.data, config.data);
    if (refreshed.error) return refreshed;
    // The correction is already recorded; a table that cannot be rewritten now is
    // rewritten by the next correction or fetched stale, never a failed correction.
    await this.evidenceTable?.write(run.data);
    return ok(undefined);
  }

  private async refreshStepOutput(
    step: AnalyseStepRef,
    run: ExtractionRun,
    config: AnalyseNodeConfig,
  ): Promise<Result<void>> {
    const records = await this.runs.listRecords(run.id);
    if (records.error) return records;
    const outputs = await this.sessionStepOutputs.listBySession(step.sessionId);
    if (outputs.error) return outputs;

    const latest = outputs.data
      .filter((output) => output.nodeId === step.nodeId)
      .sort((first, second) => second.createdAt.getTime() - first.createdAt.getTime())[0];
    if (!latest) return ok(undefined);

    const refreshed = await this.sessionStepOutputs.updateFields(
      latest.id,
      buildAnalyseStepOutput(config, records.data).fields,
    );
    return refreshed.error ? refreshed : ok(undefined);
  }
}
