# ADR-072 — The Analyse Node Waits on an Extraction Run; the Session Never Batches

- **Status**: Proposed (scoped by `analyse-node.prd.md`)
- **Date**: 2026-12-17
- **Builds on**: `033-extraction-flows.adr.md` (separate batch engine; cited by filename
  because a second ADR-033 exists), `060-analysis-is-an-extraction-run-mode.adr.md` (analysis
  is a run mode, not a new aggregate), `015-flow-versioning-snapshots.adr.md`, ADR-053 (field
  provenance)

## Context

Reviewers need two things a person cannot do reliably by hand: apply a rubric to every
document in a set with the supporting passage attached, and see patterns across the set.
The original design proposed a new `evaluation` node with its own `evaluation_run`,
`rubric` and `evidence` tables.

Wayfinder already has the machinery: the extraction run aggregate applies one schema across
many documents in a durable batch, with a cost ceiling, counts, cancellation, retry and a
summary document. ADR-060 already ruled that analysis is a run mode, not a new aggregate.
`033-extraction-flows.adr.md` §2 rules that the guided session engine must not be bent into
batch work.

A guided session already knows how to wait for asynchronous work: `pendingExecutions`
(`packages/domain/src/entities/session.ts`) holds an n8n or A2A execution until its result
arrives or its deadline passes (`poll-a2a-tasks.ts`).

## Decision

### 1. `analyse` is a guided node type that starts a linked extraction run

`FlowNodeType` gains `"analyse"`. When a session reaches the node, the use case starts an
extraction run and records a `PendingExecution` with `executor: "extraction_run"` and the
run id. The session waits exactly as it does for an A2A task. The batch engine advances the
run; when the run settles, the session resumes and the node's step output is written.

`app_extraction_runs` gains nullable `session_id` and `node_id`. A run with them set is a
**session run**: it is pinned to the guided flow's version (`flow_version_id`) and reads its
schema from the analyse node's config in that version's snapshot, not from an extraction
flow's draft. `flow_id` is the guided flow. Standalone extraction runs are unchanged.

### 2. The node's config is the schema

`AnalyseNodeConfig` holds the document set, the fields, the rules (ADR-074 for findings,
`analyse-node.prd.md` for verdicts) and the review threshold. It is versioned with the flow
like every other node config (ADR-015), so a rubric version is a flow version and needs no
table of its own.

### 3. A run has declared stages

A session run's work is split into stages, each declaring what it reads and writes:

| Stage | Reads | Writes |
|---|---|---|
| `extract` | documents | records with field results |
| `adjudicate` | records, document text | verdict field results |
| `findings` | records, verdicts | `app_extraction_findings` rows |
| `summary` | records, findings | step output, evidence-table document |

Stage status lives on the run (`stages jsonb`: name, status, `ranAfterFailed`). A failed unit
does not stop later stages; they run and carry `ranAfterFailed` naming what they follow.
Everything that can refuse does so before the run starts (schema, documents, cost estimate).

### 4. Receipts skip unchanged work

Each (document, stage) unit writes a receipt keyed on the document's content hash, the digest
of that stage's config and the model used. A unit whose receipt matches is skipped. A new
rubric (a new flow version that changes only rules) re-runs `adjudicate` onward and reuses
`extract`. Receipts are stored in `app_extraction_stage_receipts` (one row per unit; a jsonb
column on `app_extraction_documents` was considered, but receipts must outlive a re-staged
document list and be queryable per stage).

### 5. A run records what produced it

The run records the model identifier and a digest of each stage's prompt alongside
`flow_version_id`, so results stay comparable across runs when the model changes.

### 6. The estimate covers every stage

`estimate-run-fit` sizes every stage with the same code that builds its requests, so the
estimate cannot drift from the run's spend.

### 7. A session run lives as long as its session

The `app_extraction_runs` retention target skips rows whose `session_id` is set, so evidence
behind a session's analyse step is never swept while the session exists. If the session is
deleted, `session_id` is set null and the run falls back to the run policy. Sessions in a
decided lineage are protected further by ADR-077 §5.

## Alternatives considered

- **A separate evaluation aggregate.** Rejected per ADR-060.
- **The session engine iterating documents itself.** Rejected per `033-extraction-flows`
  §2: it would put checkpointing, turn leases and budgeting at risk for every flow.
- **A separate rubric table.** Rejected: a second versioning system beside flow versions.

## Consequences

- The batch worker that standalone extraction flows use gains a session-run branch.
- An analyse node in an endpoint flow can analyse every contribution's documents (ADR-076),
  delivered in thread H6.
- Session runs are kept longer than standalone runs.
- Schema: two nullable columns and a `stages`/stamp column on `app_extraction_runs`, one new
  `app_extraction_stage_receipts` table.
