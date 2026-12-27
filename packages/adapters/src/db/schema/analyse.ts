import { index, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import type { FieldSourceRef, FindingBasis, FindingCoverage } from "@wayfinder/domain";
import { sql } from "drizzle-orm";
import { app_extraction_runs } from "./wayfinder";

// One row per (document, stage) unit that has run (ADR-072 §4). A later run asks
// for a match on the document's content hash, the stage's config digest and the
// model before doing the unit again. Rows point back at the run and document
// that hold the output, so the output can be carried over rather than redone.
export const app_extraction_stage_receipts = pgTable(
  "app_extraction_stage_receipts",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    run_id: uuid("run_id")
      .notNull()
      .references(() => app_extraction_runs.id, { onDelete: "cascade" }),
    // The run's document row. Not a foreign key: the receipt must survive until
    // its run is swept, and the document rows go with the run.
    document_id: uuid("document_id").notNull(),
    stage: text("stage", { enum: ["extract", "adjudicate", "findings", "summary"] }).notNull(),
    source_sha256: text("source_sha256").notNull(),
    stage_config_digest: text("stage_config_digest").notNull(),
    model: text("model").notNull(),
    output_digest: text("output_digest"),
    created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updated_at: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    by_document_stage: index("app_extraction_stage_receipts_document_stage_idx").on(
      t.document_id,
      t.stage,
    ),
    by_run: index("app_extraction_stage_receipts_run_id_idx").on(t.run_id),
    // The lookup a later run makes: same content, stage, config and model.
    by_match: index("app_extraction_stage_receipts_match_idx").on(
      t.source_sha256,
      t.stage,
      t.stage_config_digest,
    ),
  }),
);

// What holds across the documents of one run (ADR-074). Every figure a finding
// states is in `computed_basis`; the statement is wording over it. Rows go with
// their run, and the stage replaces a run's set rather than adding to it.
export const app_extraction_findings = pgTable(
  "app_extraction_findings",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    run_id: uuid("run_id")
      .notNull()
      .references(() => app_extraction_runs.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: ["pattern", "trend", "relationship", "outlier"] }).notNull(),
    statement: text("statement").notNull(),
    record_ids: uuid("record_ids").array().notNull(),
    evidence: jsonb("evidence").$type<FieldSourceRef[]>().notNull(),
    computed_basis: jsonb("computed_basis").$type<FindingBasis>().notNull(),
    coverage: jsonb("coverage").$type<FindingCoverage>().notNull(),
    created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updated_at: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    by_run: index("app_extraction_findings_run_id_idx").on(t.run_id),
  }),
);
