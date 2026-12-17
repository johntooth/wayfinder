# ADR-074 — Cross-Document Findings Are Computed; the Model Only Explains Them

- **Status**: Proposed (scoped by `analyse-node.prd.md`)
- **Date**: 2026-12-17
- **Builds on**: ADR-072 (analyse node stages), ADR-073 (evidence), the run-facts rule in
  `packages/application/src/use-cases/extraction/run-facts.ts` ("models miscount when they
  tally a long digest themselves")

## Context

The analyse node's corpus mode reports patterns, trends, relationships and outliers across a
document set (for example "14 of 22 contracts omit a liability cap"). A claim like that is a
count. Wayfinder already learned that models miscount: `run-facts.ts` computes counts and
tells the summary narrative to use them. The original design had the model emit findings
directly.

## Decision

### 1. Findings are rows, derived from records

New table `app_extraction_findings`:

| Column | Meaning |
|---|---|
| `run_id` | the run |
| `kind` | `pattern` \| `trend` \| `relationship` \| `outlier` |
| `statement` | the model's wording of the finding |
| `record_ids` | the records the finding spans (uuid[]) |
| `evidence` | jsonb array of `FieldSourceRef` (ADR-073), drawn from those records |
| `computed_basis` | jsonb: the computation and its numbers (rule, field, counts, ordering field, threshold) |
| `coverage` | jsonb: documents analysed, excluded (with reasons), and `ranAfterFailed` |

### 2. Detection is deterministic

Pure domain functions over records and verdicts produce candidate findings:

- **pattern**: a field value or verdict shared by at least the configured threshold of
  records (counts via the existing pivot reduction, `field-report-pivot.ts`);
- **trend**: monotone or thresholded change in a numeric/date field across records ordered
  by a configured field;
- **relationship**: co-occurrence of two configured conditions above the threshold;
- **outlier**: a record whose value falls outside the pattern a field establishes.

Recurring wording across documents (for example a repeated clause) is found by
near-duplicate clustering of quoted evidence with a fixed seed, so it is reproducible.

### 3. The model writes the statement from the numbers it is given

The `findings` stage hands each candidate's `computed_basis` to the model and asks only for
a statement. The statement is stored beside the basis, so a reviewer can always see the
numbers the sentence rests on.

### 4. What is refused and what is labelled

- A finding that cites no records is refused before it is written.
- A finding whose evidence checks fail is written with those labels and listed for review.
- Coverage is always written. A pattern over a partial corpus says so.

## Alternatives considered

- **The model detects and counts.** Rejected: unreproducible and known to miscount.
- **Findings inside the run summary narrative only.** Rejected: not queryable, not
  individually reviewable, no evidence per finding.

## Consequences

- One new `app_` table, created empty.
- Authors configure thresholds and ordering fields on the analyse node.
- Findings are reproducible for a given run, config and record set.
