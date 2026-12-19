import { GetAnalyseResult, WriteEvidenceTable } from "@wayfinder/application";
import { DrizzleFindingRepository, XlsxWriter } from "@wayfinder/adapters";
import { declareRunStages } from "@wayfinder/domain";
import type { Container } from "./container";
import { unwrap } from "./e2e-fixtures";

const SEED_ANALYSE_FLOW_NAME = "E2E SEED Analyse Flow";
const SEED_ANALYSE_SESSION_TITLE = "E2E SEED Analyse Session";
const DOCUMENT_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

const SEED_DOCUMENTS = ["acme-contract.docx", "globex-contract.docx"] as const;

const quote = (documentId: string, text: string, check: "holds" | "fails") => ({
  documentId,
  locator: "Clause 4",
  quote: text,
  anchorLevel: check === "holds" ? ("span" as const) : ("document" as const),
  check,
});

// A guided session that has finished an analyse step: two contracts judged
// against two rules, with one verdict whose quoted passage was not found (so it
// is listed for review). The run is seeded through the repositories rather than
// driven through the model, so the result card and its evidence-table download
// are deterministic and need no AI.
export const seedAnalyseSession = async (
  container: Container,
  ownerUserId: string,
): Promise<{ sessionId: string; flowId: string }> => {
  const flow = unwrap(
    await container.useCases.createFlow.execute({
      name: SEED_ANALYSE_FLOW_NAME,
      description: "Seeded flow whose second step analyses uploaded contracts",
      expertRole: "Contracts Officer",
      ownerUserId,
    }),
    "create analyse flow",
  );

  const collectNode = unwrap(
    await container.useCases.createFlowNode.execute({
      flowId: flow.id,
      type: "conversational",
      name: "Collect contracts",
      positionX: 120,
      positionY: 120,
      config: { aiInstruction: "Collect the contracts.", doneWhen: "The contracts are uploaded.", outputType: "unstructured" },
    }),
    "create collect node",
  );

  const analyseNode = unwrap(
    await container.useCases.createFlowNode.execute({
      flowId: flow.id,
      type: "analyse",
      name: "Review contracts",
      positionX: 420,
      positionY: 120,
      config: {
        documentSteps: [collectNode.id],
        fields: [
          { label: "Supplier", annotation: "Supplier (text)", instruction: "The supplier's legal name.", doneWhen: null },
        ],
        rules: [
          { id: "states_abn", description: "States an ABN", severity: "high" },
          { id: "holds_insurance", description: "Requires public liability insurance", severity: "medium" },
        ],
        reviewThreshold: 0.7,
      },
    }),
    "create analyse node",
  );

  const nextNode = unwrap(
    await container.useCases.createFlowNode.execute({
      flowId: flow.id,
      type: "conversational",
      name: "Summarise the review",
      positionX: 720,
      positionY: 120,
      config: { aiInstruction: "Summarise the review.", doneWhen: "The summary is agreed.", outputType: "unstructured" },
    }),
    "create next node",
  );

  for (const [fromNodeId, toNodeId] of [
    [collectNode.id, analyseNode.id],
    [analyseNode.id, nextNode.id],
  ] as const) {
    unwrap(await container.useCases.createFlowEdge.execute({ flowId: flow.id, fromNodeId, toNodeId }), "create analyse edge");
  }

  unwrap(
    await container.useCases.updateFlow.execute(
      flow.id,
      { status: "published", visibility: { kind: "global" } },
      { canPublishToEveryone: true },
    ),
    "publish analyse flow",
  );
  // Marking the flow published does not record a version, and the analyse run
  // reads its step from the version the session is pinned to (ADR-072 §1).
  unwrap(
    await container.useCases.publishFlowVersion.execute({ flowId: flow.id, publishedByUserId: ownerUserId }),
    "publish analyse flow version",
  );

  const session = unwrap(
    await container.useCases.startSession.execute({ flowId: flow.id, userId: ownerUserId }),
    "start analyse session",
  );

  const run = unwrap(
    await container.repos.extractionRuns.createRun({
      flowId: flow.id,
      flowVersionId: session.flowVersionId ?? null,
      initiatedByUserId: ownerUserId,
      mode: "full",
      previewBoundary: 0,
      sessionId: session.id,
      nodeId: analyseNode.id,
      stages: declareRunStages(["extract", "adjudicate", "summary"]),
      modelStamp: { model: "e2e-model", stagePromptDigests: {} },
    }),
    "create analyse run",
  );

  const documents = unwrap(
    await container.repos.extractionRuns.addDocuments(
      run.id,
      SEED_DOCUMENTS.map((filename) => ({
        filename,
        treePath: filename,
        storageKey: `extraction-runs/${run.id}/inputs/${filename}`,
        mimeType: DOCUMENT_MIME,
      })),
    ),
    "add analyse documents",
  );
  for (const document of documents) {
    const stored = await container.objectStorage.put(document.storageKey, Buffer.from(`e2e seed ${document.filename}`), DOCUMENT_MIME);
    if (stored.error) throw new Error(`seed analyse input ${document.storageKey}: ${stored.error.message}`);
  }

  const records = unwrap(
    await container.repos.extractionRuns.seedRecords(
      run.id,
      documents.map((document, index) => ({
        ordinal: index,
        label: document.filename.replace(/\.docx$/, ""),
        sourceDocumentIds: [document.id],
      })),
    ),
    "seed analyse records",
  );

  const [acme, globex] = documents;
  const verdictsByRecord = [
    [
      { key: "supplier", value: "Acme, Ltd", confidence: 0.92, rationale: "Named on the cover." },
      { key: "states_abn", value: "pass", confidence: 0.95, rationale: "An ABN is stated.", sourceRef: quote(acme!.id, "ABN 12 345 678 901", "holds") },
      { key: "holds_insurance", value: "pass", confidence: 0.9, rationale: "Cover is required.", sourceRef: quote(acme!.id, "Public liability cover of $20m", "holds") },
    ],
    [
      { key: "supplier", value: "Globex", confidence: 0.88, rationale: "Named on the cover." },
      { key: "states_abn", value: "fail", confidence: 0.9, rationale: "No ABN anywhere.", sourceRef: quote(globex!.id, "Globex Pty Ltd", "holds") },
      { key: "holds_insurance", value: "pass", confidence: 0.85, rationale: "Cover is mentioned.", sourceRef: quote(globex!.id, "carries appropriate insurance", "fails") },
    ],
  ] as const;
  for (const [index, record] of records.entries()) {
    unwrap(
      await container.repos.extractionRuns.saveRecordFields(record.id, [...verdictsByRecord[index]!]),
      "save analyse verdicts",
    );
  }

  for (const document of documents) {
    unwrap(
      await container.repos.extractionRuns.settleDocument(document.id, { status: "complete", error: null }, 0),
      "settle analyse document",
    );
  }
  unwrap(await container.repos.extractionRuns.updateRunStatus(run.id, "complete"), "complete analyse run");

  const settled = unwrap(await container.repos.extractionRuns.getRun(run.id), "read analyse run");
  unwrap(
    await new WriteEvidenceTable(
      new GetAnalyseResult(
        container.repos.extractionRuns,
        container.repos.flowVersions,
        new DrizzleFindingRepository(container.db),
      ),
      new XlsxWriter(),
      container.objectStorage,
    ).write(settled),
    "write evidence table",
  );

  unwrap(
    await container.repos.sessionMessages.create({
      sessionId: session.id,
      role: "system",
      content: "Completed analysis: Review contracts. 2 documents analysed.",
      stepNodeId: analyseNode.id,
      aiPayload: {
        response: "",
        rationale: "",
        stepCompleteConfidence: 0,
        contextGathered: [],
        stepOutcome: "completed",
      },
    }),
    "create analyse outcome message",
  );

  unwrap(
    await container.repos.sessions.update(session.id, { title: SEED_ANALYSE_SESSION_TITLE, currentNodeId: nextNode.id }),
    "advance analyse session",
  );

  return { sessionId: session.id, flowId: flow.id };
};
