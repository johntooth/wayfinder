# Delivery Plan — Analyse, then Handoffs

- **Status**: Delivered (H8 merged); versions assigned 2026-12-18 (§3). Re-sorted 2026-12-17, replacing the eight-phase order approved the same day
- **PRDs**: `analyse-node.prd.md`, `flow-handoffs-and-decision-lineage.prd.md`, `approval-governance.prd.md`
- **ADRs**: 071–078
- **Base branch**: `main` (release line `alpha-4`)

This file is a meta file (`_*.md`): `validate.sh` §8 skips it, and it stays here while the
threads it lists move to `implemented/` as they ship.

## 1. Order

Analyse is delivered first, then Handoffs. Governance (the zero-trust set in ADR-078) is split:
the rules that need only an approval node and analyse evidence ship at the end of Analyse; the
rules that need cases and lineage ship at the end of Handoffs.

## 2. Thread size

One thread is one `/build` session and one PR to `main`:

- one capability a reviewer can check end to end, or one layer of a capability too large for that;
- at most one generated migration;
- at most one Playwright spec;
- one phase doc, moved to `implemented/` by `/build`.

Threads merge in the order below. Two threads can be built at the same time only if neither has a
migration; the second to merge rebases onto the first.

## 3. Versions

Versions were held on the fork while the threads were delivered, then assigned in merge order
after H8 merged. Each doc lives in `implemented/alpha-4/v<version>/`.

| Version | Thread | PR | Bump |
|---|---|---|---|
| 0.49.0 | A1 | johntooth/wayfinder#23 | MINOR |
| 0.50.0 | A2 | johntooth/wayfinder#24 | MINOR (schema) |
| 0.51.0 | A3 | johntooth/wayfinder#25 | MINOR |
| 0.52.0 | A4 | johntooth/wayfinder#26 | MINOR |
| 0.53.0 | A5 | johntooth/wayfinder#27 | MINOR |
| 0.54.0 | A6 | johntooth/wayfinder#28 | MINOR (schema) |
| 0.55.0 | A7 | johntooth/wayfinder#29 | MINOR |
| 0.56.0 | A8 | johntooth/wayfinder#30 | MINOR |
| 0.56.1 | Analyse governance QA fixes | johntooth/wayfinder#31 | PATCH |
| 0.57.0 | H1 | johntooth/wayfinder#32 | MINOR (schema) |
| 0.58.0 | H2 | johntooth/wayfinder#33 | MINOR (schema) |
| 0.59.0 | H3 | johntooth/wayfinder#34 | MINOR |
| 0.60.0 | H4 | johntooth/wayfinder#35 | MINOR (schema) |
| 0.61.0 | H5 | johntooth/wayfinder#36 | MINOR |
| 0.62.0 | H6 | johntooth/wayfinder#37 | MINOR |
| 0.63.0 | H7 | johntooth/wayfinder#38 | MINOR |
| 0.64.0 | H8 | johntooth/wayfinder#39 | MINOR |

The temporary fork override in `CLAUDE.md` and the matching notes in
`.claude/commands/{build,enhance,bugfix,doc-review}.md` are removed.

## 4. Track 1 — Analyse

| # | Thread | Depends on | Migration | E2E |
|---|---|---|---|---|
| A1 | `analyse-01-reference-integrity.phase.md` | — | none | none |
| A2 | `analyse-02-session-runs-and-receipts.phase.md` | A1 | yes | none |
| A3 | `analyse-03-evidence-anchors-and-corrections.phase.md` | A2 | none | none |
| A4 | `analyse-04-analyse-node-and-verdicts.phase.md` | A1, A2, A3 | none | none |
| A5 | `analyse-05-analyse-editor-and-evidence-table.phase.md` | A4 | none | group 3 |
| A6 | `analyse-06-cross-document-findings.phase.md` | A5 | yes | none |
| A7 | `analyse-07-governance-separation-of-duties.phase.md` | A3, A4 | none | none |
| A8 | `analyse-08-governance-recent-sign-in.phase.md` | A7 | none | group 1 |

## 5. Track 2 — Handoffs

| # | Thread | Depends on | Migration | E2E |
|---|---|---|---|---|
| H1 | `handoffs-01-cases-and-fan-out.phase.md` | A1 | yes | none |
| H2 | `handoffs-02-document-and-knowledge-hashes.phase.md` | H1 | yes | group 3 |
| H3 | `handoffs-03-decision-lineage-and-retention.phase.md` | H2 | none | none |
| H4 | `handoffs-04-joins-and-wait-mode.phase.md` | H1 | yes | none |
| H5 | `handoffs-05-join-deadlines-and-contribution-changes.phase.md` | H3, H4 | none | none |
| H6 | `handoffs-06-case-wide-analysis.phase.md` | A6, H4 | none | none |
| H7 | `handoffs-07-cross-organisation.phase.md` | H3, H4 | yes | group 4 |
| H8 | `handoffs-08-governance-case-rules.phase.md` | A7, H3 | none | none |

## 6. Merges

16 merges to `main`: 8 for Analyse, 8 for Handoffs, in the order above. Six threads were planned
with a migration (A2, A6, H1, H2, H4, H7) and always merge strictly in sequence. H7 shipped without
one (see its summary), so five carry a migration.

## 7. Issues resolved in this re-sort

| Issue | Resolution |
|---|---|
| Case-wide analysis was promised "in the joins phase" but no phase built it | New thread H6 |
| Step-up check not confirmed | Confirmed: kept as A8 |
| Session-run retention target open | Session runs follow their session (ADR-072 §7); every session in a decided lineage, the deciding session included, is excluded from every sweep (ADR-077 §5), so the final approver can trace the request back within the system |
| Version numbers fixed in advance | Removed; versions assigned in merge order after H8 (§3) |
| Governance needed cases for one rule only | Split: A7/A8 after Analyse, H8 after Handoffs |
| Analyse phase 1 and 2, handoffs phase 4 and 5 too large for one review | Split into A2/A3, A4/A5, H1/H2/H3, H4/H5 |

## 8. Approved change summary (re-sorted)

Three capabilities across sixteen threads on `main`: an analyse node that adjudicates a rubric and
finds cross-document patterns with every finding tied to cited source; approval governance
(designer-configured separation of duties, evidence re-checks and a recent sign-in requirement); and
flow-to-flow handoffs (fan-out, fan-in, wait-for-result) whose lineage follows the final decision and
is kept as long as it.

### Goal
- Reviewers get checkable evidence (verdict beside the exact passage) and cross-document patterns.
- Flow designers set separation-of-duties rules and a recent sign-in window without code.
- Processes split across 2–3 flows hand off without a mega flow.
- The final approver, and any auditor, starts from a decision and traces every contributing flow,
  approval, document and knowledge source within the system.

### Business rules changing
- Publish refuses unresolved references with stable codes; running sessions are told, not halted.
- An analyse node starts a session-linked run and the session waits; every verdict and finding cites evidence; failed checks are labelled and routed to review; counts are computed, the model explains.
- A session-linked run is never swept while its session exists; a session in a decided lineage is never swept.
- A completed handoff node creates the target session in the case, owned by the resolved assignee; the target must accept the source.
- A join continues when required slots fill, or at its deadline with `missing` slots; changes requested on a contribution reopen the upstream session.
- …and 4 more (separation-of-duties enforcement, recent sign-in, cross-organisation opt-in, `carryDocuments`).

### UI / visible behaviour
- Flow editor: analyse node, handoff node, contribution slots and join deadline, handoff acceptance, separation-of-duties rules, recent sign-in window.
- Session: evidence table with labelled checks and review filter; findings with numbers; "Awaiting contributions" with per-slot status.
- Approvals inbox: contributions and their approvers in the subject; evidence re-check results; sign-in prompt.
- New Case audit / Decision lineage page.

### Database & migration impact
- New: `app_extraction_stage_receipts` (A2), `app_extraction_findings` (A6), `app_cases` and `app_session_handoffs` (H1).
- Nullable columns on `app_extraction_runs` (A2), `app_sessions` (H1), `app_session_uploads` (H2); `origin` gains `handoff`.
- Partial unique index on `app_session_handoffs` (H4), declared `-- data-impact: preserved`.
- Permissions `flow:handoff` (H1) and `flow:handoff_cross_org` (H7) seeded and back-filled.
- jsonb-only additions everywhere else; all migrations generated and additive.

### Risks
- Flows with dangling references are refused at their next publish.
- Decided lineages are kept indefinitely, overriding message, observation and run retention for those sessions.
- Cross-organisation handoffs move data across an organisation boundary.
- Carried documents duplicate storage; uploads before H2 show as `unhashed`.
- A2 touches the batch worker that standalone extraction flows use.

### Out of scope
- Notifications for handoffs and assignments.
- Standalone extraction-flow features beyond analyse-node needs.
- Womblex as a service; external ledger or PKI beyond existing signing.
- Any automatic decision by the analyse node.

### Build details
- **Architecture:** complies with ADR-001; rules are pure domain, persistence in adapters, wiring in the container.
- **Docs:** 3 PRDs, 8 ADRs (071–078), 16 phase docs, this plan.
- **Version:** one MINOR per thread, assigned in merge order after H8: 0.49.0–0.64.0 (§3).
