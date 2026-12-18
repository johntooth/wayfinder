import { CarryHandoffDocuments } from "@wayfinder/application";
import { sha256Bytes } from "@wayfinder/adapters";
import { ok } from "@wayfinder/domain";
import type { Container } from "./container";
import { unwrap } from "./e2e-fixtures";

const SEED_HANDOFF_FLOW_NAME = "E2E SEED Handoff Flow";
const SEED_HANDOFF_FILENAME = "handoff-brief.txt";
const SEED_HANDOFF_CONTENT = "Brief carried from the source session by a handoff.";

// A session that received a document a handoff carried: a source session with an
// uploaded file and a second session holding the engine's copy of it. The copy is
// made by the real carrier against real storage and the database, so the
// download route and the composer link are exercised on genuine rows; the
// handoff step itself is covered at the use-case layer. Text indexing is left
// out because retrieval is not under test and needs an embeddings service.
export const seedHandoffSession = async (
  container: Container,
  ownerUserId: string,
): Promise<{ sessionId: string }> => {
  const flow = unwrap(
    await container.useCases.createFlow.execute({
      name: SEED_HANDOFF_FLOW_NAME,
      description: "Seeded flow for a session that received a handoff's documents",
      expertRole: "Case Officer",
      ownerUserId,
    }),
    "create handoff flow",
  );
  unwrap(
    await container.useCases.createFlowNode.execute({
      flowId: flow.id,
      type: "conversational",
      name: "Review the brief",
      positionX: 120,
      positionY: 120,
      config: { aiInstruction: "Review the brief.", doneWhen: "The brief is reviewed.", outputType: "unstructured" },
    }),
    "create handoff node",
  );
  // A session only starts on a published flow, pinned to its recorded version.
  unwrap(
    await container.useCases.updateFlow.execute(flow.id, { status: "published" }),
    "publish handoff flow",
  );
  unwrap(
    await container.useCases.publishFlowVersion.execute({ flowId: flow.id, publishedByUserId: ownerUserId }),
    "publish handoff flow version",
  );

  const source = unwrap(
    await container.useCases.startSession.execute({ flowId: flow.id, userId: ownerUserId }),
    "start handoff source session",
  );
  const target = unwrap(
    await container.useCases.startSession.execute({ flowId: flow.id, userId: ownerUserId }),
    "start handoff target session",
  );

  const storagePath = `session/${source.id}/${SEED_HANDOFF_FILENAME}`;
  const content = Buffer.from(SEED_HANDOFF_CONTENT);
  unwrap(await container.objectStorage.put(storagePath, content, "text/plain"), "store handoff source file");
  const upload = unwrap(
    await container.useCases.addSessionUpload.execute({
      sessionId: source.id,
      filename: SEED_HANDOFF_FILENAME,
      mimeType: "text/plain",
      sizeBytes: content.length,
      storagePath,
      extractedText: SEED_HANDOFF_CONTENT,
      extractionStatus: "complete",
      content,
    }),
    "add handoff source upload",
  );

  unwrap(
    await new CarryHandoffDocuments({
      objectStorage: container.objectStorage,
      sessionUploads: container.repos.sessionUploads,
      documentIndexer: { indexDocument: async () => ok({ chunkCount: 0 }) },
      documentChunks: container.repos.documentChunks,
      hashBytes: sha256Bytes,
    }).execute({ toSessionId: target.id, uploads: [upload] }),
    "carry handoff documents",
  );

  return { sessionId: target.id };
};
