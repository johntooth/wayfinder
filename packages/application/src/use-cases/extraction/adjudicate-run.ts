import {
  analyseRulesOf,
  anchorSourceRef,
  domainError,
  err,
  ok,
  parseVerdict,
  type AnalyseNodeConfig,
  type AnalyseRule,
  type ExtractionDocument,
  type ExtractionFieldResult,
  type ExtractionPromptBudget,
  type ExtractionRecord,
  type ExtractionRun,
  type IDocumentExtractor,
  type IExtractionRunRepository,
  type IFlowVersionRepository,
  type ILanguageModel,
  type IObjectStorage,
  type IStageReceiptRepository,
  type Result,
  type StageCounts,
} from "@wayfinder/domain";
import { buildAdjudicationResultSchema, type AdjudicationVerdictData } from "@wayfinder/shared";
import { digestOf, sha256Hex } from "../../services/digest";
import { estimateTokens } from "../document/structured-fields";
import { buildAdjudicationSystemPrompt, buildAdjudicationUserPrompt } from "./build-adjudication-prompt";
import { extractionOutputBudget, extractionPromptCeiling } from "./extract-document-fields";

export interface AdjudicateRunOptions {
  resolvePromptBudget: () => Promise<ExtractionPromptBudget>;
}

interface Judgement {
  rules: AnalyseRule[];
  guidance: string;
  stageConfigDigest: string;
  model: string;
}

type Judged = { kind: "judged"; verdicts: ExtractionFieldResult[] };
type Reused = { kind: "reused" };

const isRuleResult = (rules: AnalyseRule[]) => (field: ExtractionFieldResult) =>
  rules.some((rule) => rule.id === field.key);

// The `adjudicate` stage of a session run (ADR-072 §3): reads each document's
// text and extracted fields and writes one verdict per rule onto the document's
// record, every one carrying either a checked passage or an explicit label.
//
// A document that cannot be judged is counted failed and the rest carry on; the
// stage never stops the run. A document whose content, the rules and the model
// all match an earlier receipt is not asked about again (ADR-072 §4).
export class AdjudicateRun {
  constructor(
    private readonly runs: IExtractionRunRepository,
    private readonly flowVersions: IFlowVersionRepository,
    private readonly storage: IObjectStorage,
    private readonly extractor: IDocumentExtractor,
    private readonly languageModel: ILanguageModel,
    private readonly receipts: IStageReceiptRepository,
    private readonly options: AdjudicateRunOptions,
  ) {}

  async handle(run: ExtractionRun): Promise<Result<StageCounts>> {
    const judgement = await this.judgementFor(run);
    if (judgement.error) return judgement;

    const documents = await this.runs.listDocuments(run.id);
    if (documents.error) return documents;
    const records = await this.runs.listRecords(run.id);
    if (records.error) return records;

    const counts: StageCounts = { done: 0, failed: 0, skipped: 0 };
    for (const record of records.data) {
      const document = documents.data.find((candidate) => candidate.id === record.sourceDocumentIds[0]);
      if (!document || document.status !== "complete") continue;

      const outcome = await this.adjudicate(run, judgement.data, document, record);
      if (outcome.error) {
        counts.failed += 1;
        continue;
      }
      if (outcome.data.kind === "reused") counts.skipped += 1;
      else counts.done += 1;
    }
    return ok(counts);
  }

  private async judgementFor(run: ExtractionRun): Promise<Result<Judgement>> {
    if (run.flowVersionId === null || run.nodeId == null) {
      return err(domainError("VALIDATION_FAILED", "This run has no version or step to read rules from."));
    }
    const version = await this.flowVersions.getById(run.flowVersionId);
    if (version.error) return version;
    const node = version.data?.snapshot.nodes.find((candidate) => candidate.id === run.nodeId);
    if (!node) return err(domainError("NOT_FOUND", "The step this run serves is not in its pinned version."));

    const config = node.config as AnalyseNodeConfig;
    const rules = analyseRulesOf(config);
    if (rules.length === 0) {
      return err(domainError("VALIDATION_FAILED", "The step has no rules to judge documents against."));
    }
    const guidance = config.instruction?.trim() ?? "";
    return ok({
      rules,
      guidance,
      stageConfigDigest: await digestOf({ rules, instruction: guidance }),
      model: run.modelStamp?.model ?? "",
    });
  }

  private async adjudicate(
    run: ExtractionRun,
    judgement: Judgement,
    document: ExtractionDocument,
    record: ExtractionRecord,
  ): Promise<Result<Judged | Reused>> {
    const bytes = await this.storage.get(document.storageKey);
    if (bytes.error) return bytes;
    const sourceSha256 = await sha256Hex(bytes.data);

    const reused = await this.reuseEarlierVerdicts(judgement, sourceSha256, record);
    if (reused) return reused;

    const verdicts = await this.askModel(judgement, document, record, bytes.data);
    if (verdicts.error) return verdicts;

    const saved = await this.saveVerdicts(judgement, record, verdicts.data);
    if (saved.error) return saved;

    await this.receipts.record({
      runId: run.id,
      documentId: document.id,
      stage: "adjudicate",
      sourceSha256,
      stageConfigDigest: judgement.stageConfigDigest,
      model: judgement.model,
      outputDigest: await digestOf(verdicts.data),
    });
    return ok({ kind: "judged", verdicts: verdicts.data });
  }

  // Carries an earlier run's verdicts over when nothing they depend on has
  // changed. Null when there is no usable earlier answer, in which case the
  // document is judged as normal — a receipt that points at nothing is not a
  // reason to leave a document unjudged.
  private async reuseEarlierVerdicts(
    judgement: Judgement,
    sourceSha256: string,
    record: ExtractionRecord,
  ): Promise<Result<Reused> | null> {
    const receipt = await this.receipts.findMatching({
      sourceSha256,
      stage: "adjudicate",
      stageConfigDigest: judgement.stageConfigDigest,
      model: judgement.model,
    });
    if (receipt.error || !receipt.data) return null;

    const earlier = await this.runs.listRecords(receipt.data.runId);
    if (earlier.error) return null;
    const earlierRecord = earlier.data.find((candidate) =>
      candidate.sourceDocumentIds.includes(receipt.data!.documentId),
    );
    if (!earlierRecord) return null;

    const verdicts = earlierRecord.fields.filter(isRuleResult(judgement.rules));
    if (verdicts.length !== judgement.rules.length) return null;

    const saved = await this.saveVerdicts(judgement, record, verdicts);
    return saved.error ? saved : ok({ kind: "reused" });
  }

  private async askModel(
    judgement: Judgement,
    document: ExtractionDocument,
    record: ExtractionRecord,
    bytes: Buffer,
  ): Promise<Result<ExtractionFieldResult[]>> {
    const extracted = await this.extractor.extract({
      buffer: bytes,
      mimeType: document.mimeType,
      filename: document.filename,
    });
    if (extracted.error) return extracted;
    const text = extracted.data;
    if (text.trim().length === 0) {
      return err(domainError("VALIDATION_FAILED", "The document has no readable text."));
    }

    const ruleIds = judgement.rules.map((rule) => rule.id);
    const system = buildAdjudicationSystemPrompt({ rules: judgement.rules, guidance: judgement.guidance });
    const prompt = buildAdjudicationUserPrompt({
      filename: document.filename,
      text,
      extracted: record.fields
        .filter((field) => !isRuleResult(judgement.rules)(field) && field.value.trim().length > 0)
        .map((field) => ({ label: field.key, value: field.value })),
      ruleIds,
    });

    // Judged whole or not at all: a verdict from part of a document would read as
    // a judgement of the document, and a quote could sit in the part not read.
    const budget = await this.options.resolvePromptBudget();
    const roomTokens = extractionPromptCeiling(budget, ruleIds.length) - estimateTokens(system) - estimateTokens(prompt);
    if (roomTokens < 0) {
      return err(domainError("VALIDATION_FAILED", "The document is too large to judge in one model call."));
    }

    const reply = await this.languageModel.generateObject<Record<string, AdjudicationVerdictData>>({
      purpose: "extractionFieldExtraction",
      userId: undefined,
      flowId: undefined,
      system,
      prompt,
      schema: buildAdjudicationResultSchema(ruleIds),
      maxTokens: extractionOutputBudget(ruleIds.length),
    });
    if (reply.error) return reply;

    return this.toResults(judgement.rules, reply.data.object, document.id, text);
  }

  private toResults(
    rules: AnalyseRule[],
    object: Record<string, AdjudicationVerdictData>,
    documentId: string,
    text: string,
  ): Result<ExtractionFieldResult[]> {
    const results: ExtractionFieldResult[] = [];
    for (const rule of rules) {
      const reply = object[rule.id];
      const verdict = reply ? parseVerdict(reply.verdict) : null;
      if (!reply || !verdict) {
        return err(domainError("VALIDATION_FAILED", `The model gave no usable verdict for rule "${rule.id}".`));
      }
      results.push({
        key: rule.id,
        value: verdict,
        confidence: Math.min(1, Math.max(0, reply.confidence / 100)),
        rationale: reply.rationale,
        // Anchored even with no passage: the label says there was nothing to check.
        sourceRef: anchorSourceRef(
          { documentId, locator: reply.sourceRef?.locator ?? "", ...(reply.sourceRef ? { quote: reply.sourceRef.quote } : {}) },
          text,
        ),
      });
    }
    return ok(results);
  }

  private saveVerdicts(
    judgement: Judgement,
    record: ExtractionRecord,
    verdicts: ExtractionFieldResult[],
  ): Promise<Result<void>> {
    const kept = record.fields.filter((field) => !isRuleResult(judgement.rules)(field));
    return this.runs.saveRecordFields(record.id, [...kept, ...verdicts]);
  }
}
