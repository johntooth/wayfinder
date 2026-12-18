# Implementation summary — H2 Document and Knowledge Hashes, Carried Documents

- **Phase doc**: `handoffs-02-document-and-knowledge-hashes.phase.md`
- **ADRs**: ADR-077 §2–§4
- **Upstream version bump**: MINOR (schema change). Not bumped on the fork.
- **Release line**: alpha-4

## What was built

- Domain: `sha256` and `handedOffFromUploadId` on session uploads; `sha256` on `SessionDocument` and on
  `FlowContextDoc` (set only in a published snapshot, by `withKnowledgeHashes`); `chunkId` and `chunkVersion` on
  `RetrievedChunk`; `RetrievedChunkRecord`, `InjectedDocumentRecord` and `retrievedChunkRecords` on
  `AiTurnPayload` (`retrievedChunks`, `injectedDocuments`); `carryDocuments` (`none` | `selected` | `all`) and
  `carryFromSteps` on a handoff target with `selectCarriedUploads`; `CarriedDocumentRecord` on the handoff row.
- Application: `AddSessionUpload` hashes the uploaded bytes; `GenerateDocument` hashes the generated file and
  writes a `document.generated` audit event; `UpdateDocumentFields` replaces the hash with the edited file's
  (an edit writes a new file) and adds it to the existing audit event; `PublishFlowVersion` stamps knowledge hashes
  into the snapshot; `CarryHandoffDocuments` copies uploads (all or none), and `RunHandoffNode` selects the uploads,
  carries them into each started session and records the hashes on the handoff row. A carry failure fails the handoff.
- Adapters: columns `app_session_uploads.sha256`, `.handed_off_from_upload_id`, `app_session_handoffs.carried_documents`;
  the chunk search returns the chunk id and its version (1 plus the curation history rows).
- Web: each turn's payload records retrieved chunks and the uploads injected whole; the pre-generation gate records
  the knowledge documents it grades against; a download route for a session's uploads and a download link on the
  composer's file pills; a "Documents to send along" picker on each handoff target.
- E2E seed: a session that received a carried document.

## Files

- **Created**: domain `knowledge-hashes.test.ts`, `retrieved-chunk-record.test.ts`; application
  `carry-handoff-documents.ts` (+ test); adapters `0068_handoff_documents_and_hashes.sql`; web
  `uploads/[uploadId]/route.test.ts`, `e2e-fixtures-handoff.ts`, `e2e/phase-handoff-carried-documents.spec.ts`.
- **Modified**: the entities, use cases, repositories, schema, containers, turn helpers and handoff editor named above;
  `docs/features.md`.

## Migrations

`0068_handoff_documents_and_hashes.sql` (generated, additive; declares `data-impact: preserved`). The self-referencing
foreign key is named by hand because the generated name exceeded 63 characters.

## Tests

Domain: carry validation and selection, knowledge hashes, chunk records. Application: upload hash, document hash and
audit event, edited-document hash, publish stamping, the carrier (copy, storage path, indexing, rollback on failure),
`RunHandoffNode` carrying (none / all / selected, hashes on the row, failure). Web: the form model, the download route,
turn evidence records, the turn payload. Suites for domain, application, adapters (db, auth, agents, repositories) and
web (api, canvas, chat, server, lib) were run, with type-checks; the full validation and e2e are left to CI.

## E2E

One spec, group 3 (file download): the receiving session's composer link downloads the carried file, and the bytes
match. It reads a seeded session whose copy was made by the real carrier. Not run locally; CI runs it.

## Deviations from the phase doc

- The phase doc places chunk versions on the hybrid retriever; per-turn retrieval actually runs through
  `IDocumentChunkRepository.search`, so the chunk id and version were added there. The hybrid retriever (curation
  search) is unchanged.
- `app_session_handoffs.carried_documents` (jsonb) was added so the handoff row records the hashes, as the phase asks;
  the doc's migration list names only the two upload columns.
- Generated documents store their hash in the existing `SessionDocument` jsonb, not a new column.
- The analyse node's injected documents are recorded by the run's document rows, whose storage key is the upload's
  storage path and so joins to the hashed upload; no column was added to the extraction tables.
- The e2e spec downloads a seeded carried copy rather than driving a handoff through the UI, which needs an AI turn.
  A download route and link for session uploads did not exist and were added.
- The component test for the picker is a model test (`handoff-step-model.test.ts`); the repo has no component harness.

## Known limitations

- A carry failure leaves the target session started but empty and the handoff `failed`; it is not removed.
- A copy that cannot be indexed for retrieval is still readable in full; indexing failure is not reported.
- A chunk's version is derived from its curation history count, so it is not a stable id across a restore of history.
- Uploads before this thread show no hash; nothing is back-filled.

## QA remediation

- The e2e seed (`seedHandoffSession`) started sessions on an unpublished flow, so `POST /api/test/seed` returned 500
  and every e2e spec would fail at the seed step. The seed now publishes the flow and records a version first.
  `phase-handoff-carried-documents.spec.ts` was then run and passes.
- When carrying documents fails part-way, the copies already made are now also removed from retrieval
  (`deleteByStoragePath`), so a rolled-back copy is not searchable in the target session.
