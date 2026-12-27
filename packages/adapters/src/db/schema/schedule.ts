import { sql } from "drizzle-orm";
import { boolean, foreignKey, index, integer, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { app_flow_nodes, app_flows, app_sessions } from "./wayfinder";

export const app_session_schedules = pgTable(
  "app_session_schedules",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    session_id: uuid("session_id")
      .notNull()
      .references(() => app_sessions.id, { onDelete: "cascade" }),
    flow_id: uuid("flow_id")
      .notNull()
      .references(() => app_flows.id, { onDelete: "cascade" }),
    node_id: uuid("node_id")
      .notNull()
      .references(() => app_flow_nodes.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: ["relative", "cron", "at", "recurrence"] }).notNull(),
    spec: text("spec").notNull(),
    recurring: boolean("recurring").notNull().default(false),
    next_fire_at: timestamp("next_fire_at", { withTimezone: true }).notNull(),
    last_fired_at: timestamp("last_fired_at", { withTimezone: true }),
    occurrence_count: integer("occurrence_count").notNull().default(0),
    max_occurrences: integer("max_occurrences"),
    status: text("status", { enum: ["active", "completed", "cancelled", "failed"] })
      .notNull()
      .default("active"),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
    created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updated_at: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    by_due: index("app_session_schedules_status_next_fire_at_idx").on(t.status, t.next_fire_at),
    by_session: index("app_session_schedules_session_id_idx").on(t.session_id),
  }),
);

// Append-only audit of every schedule fire. Rows are never updated; this is the
// per-fire history that app_session_schedules (current state only) cannot give.
export const app_session_schedule_runs = pgTable(
  "app_session_schedule_runs",
  {
    id: uuid("id").primaryKey().default(sql`gen_random_uuid()`),
    // The foreign key is declared below with an explicit name: the one drizzle
    // derives from the column (…_schedule_id_app_session_schedules_id_fk) is 65
    // characters, and Postgres truncates identifiers at 63 — so the name in the
    // database never matches the snapshot and drizzle-kit push re-creates the
    // constraint on every run.
    schedule_id: uuid("schedule_id").notNull(),
    session_id: uuid("session_id")
      .notNull()
      .references(() => app_sessions.id, { onDelete: "cascade" }),
    flow_id: uuid("flow_id")
      .notNull()
      .references(() => app_flows.id, { onDelete: "cascade" }),
    node_id: uuid("node_id")
      .notNull()
      .references(() => app_flow_nodes.id, { onDelete: "cascade" }),
    outcome: text("outcome", { enum: ["recurred", "completed", "failed"] }).notNull(),
    occurrence: integer("occurrence").notNull(),
    fired_at: timestamp("fired_at", { withTimezone: true }).notNull(),
    next_fire_at: timestamp("next_fire_at", { withTimezone: true }),
    error: text("error"),
    created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updated_at: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    by_created: index("app_session_schedule_runs_created_at_idx").on(t.created_at),
    by_schedule: index("app_session_schedule_runs_schedule_id_idx").on(t.schedule_id),
    schedule_fk: foreignKey({
      columns: [t.schedule_id],
      foreignColumns: [app_session_schedules.id],
      name: "app_session_schedule_runs_schedule_id_fk",
    }).onDelete("cascade"),
  }),
);
