# ADR-077 — Decision Lineage: What Follows a Decision, and How Long It Is Kept

- **Status**: Proposed (scoped by `flow-handoffs-and-decision-lineage.prd.md`)
- **Date**: 2026-12-17
- **Builds on**: ADR-040 (decision-time snapshot, immutable once decided), `033-immutable-audit-log-and-legal-hold.adr.md` (append-only
  audit log, hash chain, legal hold), ADR-068 (frozen PDF as the signed record), ADR-075,
  ADR-076, ADR-028 (knowledge curation, chunk versions)

## Context

When several flows contribute to an outcome, an auditor must be able to start from the
final decision and see everything behind it. Today:

- the approval record (`app_session_approvals.record_snapshot`) describes one session;
- uploads have no content hash and are deleted with their session
  (`app_session_uploads.session_id … onDelete: "cascade"`), and the retention sweep deletes
  sessions;
- signed outputs carry a SHA-256 (ADR-068); unsigned generated documents do not;
- knowledge documents are listed in the version snapshot (`contextDocs`) without a hash, and
  retrieval records only a count: `retrievedChunkCount` on `AiTurnPayload`, whose comment
  notes "retrieval results are not persisted anywhere".

Three kinds of document are involved, and they behave differently:

1. **Uploaded context and working documents** (uploads, generated documents, manual edits,
   signed PDFs) follow the decision for auditability, always.
2. **Carried documents** become working context in a downstream session. Optional.
3. **Knowledge documents** bound to a flow do not follow, but their involvement is recorded.

## Decision

### 1. Lineage is locked into the decision record

When an approval decides, the use case walks `app_session_handoffs` upstream from the
deciding session (only sessions that actually contributed, not siblings in the case) and
writes `record_snapshot.lineage`:

- each contributing session: id, flow, flow version, assignee, outcome;
- each approval in those sessions: decision, decider, time, signature method;
- each handoff: inputs and result hashes;
- each upload and working document: session, step, filename, `sha256`;
- knowledge used (§4).

`record_snapshot` is immutable once decided (ADR-040), so the lineage cannot be changed.

### 2. Hashes are taken when content is written

- `app_session_uploads` gains nullable `sha256`, computed on upload.
- Generated documents gain a SHA-256 when produced, recorded on the document and as an audit
  event. Signed outputs keep their ADR-068 fingerprint.
- Uploads written before this ships have no hash; lineage lists them as `unhashed`. Nothing is
  back-filled.

### 3. Carried documents are copies

`carryDocuments` (ADR-075) copies the selected files into the target session's uploads at
handoff time. The copy records `handed_off_from_upload_id` (new nullable column) and its hash,
and the handoff row records the hashes. Copies, not references, because a reference would
break when the source session is swept and would make the target owner depend on access to
the source session.

### 4. Knowledge involvement is recorded, not carried

- At publish, each knowledge document in `contextDocs` gets a content hash in the version
  snapshot.
- Each turn that retrieves chunks records them on `ai_payload.retrievedChunks`: chunk id,
  chunk version (ADR-028), source filename, score. Steps that inject whole documents (the
  pre-generation gate, the analyse node) record which documents they injected.
- `record_snapshot.lineage.knowledge` lists the documents and chunk versions involved across
  contributing sessions, by reference and hash only.

If a flow and its knowledge base are deleted, the record still proves what was used but
cannot show its text.

### 5. Retention follows the decision

The retention sweep (`apply-retention-policies.ts`) already excludes the sessions under a legal
hold from every session-scoped target. It also excludes every session named in a decided
lineage that spans at least one handoff, the deciding session included: messages,
observations, audit rows and session runs (ADR-072 §7) are kept as long as the decision, so
the final approver in a chain of flows can trace the request within the system. A decision
in a session with no handoffs keeps today's retention. No new hold rows are needed.

### 6. The lineage view respects access

The Case audit / Decision lineage page shows a full session where the viewer has access
(`ResolveSessionAccess`), and only its payload, outcome and hashes where they do not.
Users with audit permission see everything, as with the audit log today.

## Consequences

- Sessions in a decided lineage that spans a handoff are kept indefinitely, overriding their
  own retention policy.
- Carried documents duplicate storage.
- Columns: `app_session_uploads.sha256`, `app_session_uploads.handed_off_from_upload_id`;
  everything else is jsonb on existing columns.
