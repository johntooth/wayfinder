# Phase — H2 Document and Knowledge Hashes, Carried Documents

- **Status**: Awaiting review
- **Version**: not bumped on the fork; set when sent upstream (upstream bump: MINOR — schema change)
- **PRD**: `docs/development/prd/flow-handoffs-and-decision-lineage.prd.md`
- **ADRs**: ADR-077 §2–§4
- **Sequence**: thread H2 of `_delivery-plan-analyse-then-handoffs.md`; after H1

## 1. Problem

Uploads and unsigned generated documents carry no content hash, knowledge documents have no hash in the
version snapshot, retrieval records only a count, and a handoff cannot pass documents on. Lineage (H3)
needs all of these first.

## 2. Goals

- `sha256` on uploads, computed on upload.
- SHA-256 on unsigned generated documents when produced, recorded with the document and as an audit event.
- Knowledge hashes in the version snapshot at publish.
- Retrieved chunks recorded per turn (`ai_payload.retrievedChunks`: chunk id, chunk version, source, score);
  injected whole documents recorded by the steps that inject them, the analyse node included.
- Optional `carryDocuments` on the handoff node, copying files with `handed_off_from_upload_id` and hashes.

## 3. Non-goals

- Lineage itself and retention (H3).
- Back-filling hashes for existing uploads; they show as `unhashed`.

## 4. Approach

Hashing is done in the application layer on write through an injected SHA-256 primitive, as
`audit-hash.ts` does. The hybrid retriever port returns chunk version ids so the turn can record them.

## 5. Key entities / files

- `packages/domain/src/entities/` — `session-message.ts` (`retrievedChunks`), `flow-version.ts`
  (knowledge hashes), `flow-node.ts` (`HandoffNodeConfig.carryDocuments`)
- `packages/domain/src/ports/hybrid-retriever.ts` and its adapter — return chunk version ids
- `packages/application/src/use-cases/flow/publish-flow-version.ts` — knowledge hashes
- Upload and document generation use cases — hashes
- `packages/application/src/use-cases/automation/run-handoff-node.ts` — `carryDocuments`
- `packages/adapters/src/db/schema/wayfinder.ts`
- `apps/web` — `carryDocuments` picker in the handoff node panel

## 6. Implementation steps (test-first per CLAUDE.md)

1. Use-case tests: an upload stores its hash; a generated document records its hash and an audit event;
   publish stores knowledge hashes; `carryDocuments` copies with `handed_off_from_upload_id` and hashes,
   and the handoff row records them.
2. Retrieval tests: retrieved chunks recorded with chunk version and score.
3. Implement, then generate the migration.
4. Component test for the `carryDocuments` picker.

## 7. Acceptance criteria

- [ ] Every upload and unsigned generated document written after this thread has a SHA-256.
- [ ] Each turn that retrieves records chunk id, version, source and score.
- [ ] A carried copy's hash matches its source.

## 8. Playwright e2e

Group 3 (file upload and download): one spec that uploads in the source flow, hands off with
`carryDocuments`, and downloads the carried copy in the target session.

## 9. Migration

Generated, additive: `app_session_uploads` gains nullable `sha256 text` and nullable
`handed_off_from_upload_id uuid`. No destructive or blocking statements.

## 10. Risks / open questions

- Carried documents duplicate storage.
- Build confirms where generated documents are stored. If the store is a table with no hash column, this
  thread's migration adds a nullable `sha256` there too; otherwise the hash is jsonb on the existing record.
