# ADR-071 — References Resolve at Publish and at Load, Never Silently at Run Time

- **Status**: Proposed (scoped by `flow-handoffs-and-decision-lineage.prd.md`)
- **Date**: 2026-12-17
- **Builds on**: ADR-015 (`015-flow-versioning-snapshots.adr.md`), ADR-040 (`FieldValueSource` reuse),
  ADR-064 (trigger inputs)
- **Needed by**: ADR-075 (handoffs), ADR-076 (contribution slots), ADR-072 (analyse node inputs)

## Context

A step reads an earlier step's output through `FieldValueSource`
(`{ kind: "step_field"; nodeId; fieldKey }`). The reference is resolved only while the
session runs, and a reference that cannot be resolved reads as empty:

```typescript
if (!latest) return "";
return latest.fields.find((field) => field.key === fieldKey)?.value ?? "";
```

— `packages/application/src/services/resolve-field-values.ts`

`PublishFlowVersion` refuses unresolved imports and verbatim-only violations, but nothing
checks that a `step_field` reference names a node that is upstream of the reader, or a field
that node actually produces. ADR-064 accepted the same behaviour for `trigger_input` on a
manually started session.

Today the cost is a blank prompt value. Under handoffs (ADR-075) and joins (ADR-076) it
becomes worse: a handoff mapping that resolves to empty starts another flow with missing
inputs, and a slot keyed on an empty value cannot be matched. The womblex pipeline
(`cloud/workflow_order.py`) shows the alternative: check the dependency graph before
anything runs and refuse with stable codes.

## Decision

### 1. A pure reference checker in the domain

`checkFlowReferences(graph, nodes, snapshotMeta)` walks every value source in every node's
config and returns a list of issues, each with a stable code:

| Code | Meaning |
|---|---|
| `input_missing` | The referenced node or field does not exist in this version |
| `input_out_of_order` | The referenced node exists but is not upstream of the reader |
| `input_unreachable` | The referenced node is upstream only on a branch that cannot precede the reader |
| `target_input_missing` | A handoff mapping does not cover a required input of the target's published version |
| `target_slot_unknown` | A handoff names a slot the target does not declare |

Upstream is computed with the existing `reachableNodeIds` (`flow-graph.ts`) over the reversed
edges. The checker is pure and unit-tested; it lives beside `flow-graph.ts`.

### 2. Two check points, one checker

- **Publish** (`PublishFlowVersion`): any issue refuses the publish with
  `VALIDATION_FAILED`, the issues listed by node name. All issues are collected before
  refusing, so an author fixes them in one pass.
- **Load** (when a session is started on, or resumes, a version): the same checker runs
  again, because a version can outlive the rules it passed, and a handoff target can be
  republished after the source was. At load, a running session is never halted:
  - a session that has not started is refused with the same codes;
  - a session already running records the issue as a system message and an audit event
    (`flow.reference_unresolved`) and continues.

### 3. Run time reports instead of returning `""`

`lookupStepField` keeps its signature for existing callers, but the resolver records an
unresolved reference on the turn (`ai_payload.unresolvedReferences`) and in the audit log.
The value stays empty so in-flight behaviour does not change.

## Alternatives considered

- **Fail running sessions at load.** Rejected: it would strand operators mid-flow over a
  rule the version passed when it was published.
- **Check only at publish.** Rejected: handoff targets are republished independently, so the
  source's publish-time check goes stale.

## Consequences

- Flows that publish today with dangling references are refused at their next publish. The
  existing published versions are unaffected.
- Handoff and join configuration (ADR-075, ADR-076) is validated by the same code path.
- No schema change.
