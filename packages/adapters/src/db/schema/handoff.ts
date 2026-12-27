import { sql } from "drizzle-orm";
import { index, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import type { CarriedDocumentRecord } from "@wayfinder/domain";
import { app_cases, app_flow_versions, app_flows, app_sessions } from "./wayfinder";

// One edge of a case's lineage (ADR-075 §4): a source session handing work to a
// target flow. A table rather than a parent column on the session, because
// fan-in gives a session several sources.
export const app_session_handoffs = pgTable(
  "app_session_handoffs",
  {
    id: uuid("id")
      .primaryKey()
      .default(sql`gen_random_uuid()`),
    case_id: uuid("case_id")
      .notNull()
      .references(() => app_cases.id, { onDelete: "cascade" }),
    from_session_id: uuid("from_session_id")
      .notNull()
      .references(() => app_sessions.id, { onDelete: "cascade" }),
    // The handoff step on the source flow. Not a foreign key: the node row can
    // be rewritten by a restore while the lineage must keep naming it.
    from_node_id: uuid("from_node_id").notNull(),
    // Null until the target session exists.
    to_session_id: uuid("to_session_id").references(() => app_sessions.id, { onDelete: "set null" }),
    to_flow_id: uuid("to_flow_id")
      .notNull()
      .references(() => app_flows.id, { onDelete: "cascade" }),
    to_flow_version_id: uuid("to_flow_version_id").references(() => app_flow_versions.id, {
      onDelete: "set null",
    }),
    // The contribution slot this handoff fills; used from joins onward.
    slot: text("slot"),
    mode: text("mode", { enum: ["continue", "wait"] }).notNull(),
    inputs: jsonb("inputs").$type<Record<string, unknown>>().notNull(),
    inputs_sha256: text("inputs_sha256").notNull(),
    status: text("status", { enum: ["created", "delivered", "completed", "failed", "superseded"] })
      .notNull()
      .default("created"),
    result: jsonb("result").$type<Record<string, unknown>>(),
    result_sha256: text("result_sha256"),
    // The uploads this handoff copied into the target session, with their hashes
    // (ADR-077 §3).
    carried_documents: jsonb("carried_documents").$type<CarriedDocumentRecord[]>().notNull().default([]),
    created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updated_at: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    by_case: index("app_session_handoffs_case_id_idx").on(t.case_id),
    by_from_session: index("app_session_handoffs_from_session_id_idx").on(t.from_session_id),
    by_to_session: index("app_session_handoffs_to_session_id_idx").on(t.to_session_id),
    // A slot holds one active contribution at a time; superseded and failed rows
    // stay for the record (ADR-076 §2).
    one_active_per_slot: uniqueIndex("app_session_handoffs_active_slot_uidx")
      .on(t.case_id, t.to_flow_id, t.slot)
      .where(sql`${t.slot} IS NOT NULL AND ${t.status} NOT IN ('superseded', 'failed')`),
  }),
);
