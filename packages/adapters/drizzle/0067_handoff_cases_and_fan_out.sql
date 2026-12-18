-- data-impact: preserved — adds tables and nullable columns only; the back-fill inserts with ON CONFLICT DO NOTHING, so a grant an admin already set is left untouched
CREATE TABLE "app_cases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"root_session_id" uuid,
	"title" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "app_session_handoffs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"case_id" uuid NOT NULL,
	"from_session_id" uuid NOT NULL,
	"from_node_id" uuid NOT NULL,
	"to_session_id" uuid,
	"to_flow_id" uuid NOT NULL,
	"to_flow_version_id" uuid,
	"slot" text,
	"mode" text NOT NULL,
	"inputs" jsonb NOT NULL,
	"inputs_sha256" text NOT NULL,
	"status" text DEFAULT 'created' NOT NULL,
	"result" jsonb,
	"result_sha256" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "app_flows" ADD COLUMN "accepts_handoffs_from" jsonb;--> statement-breakpoint
ALTER TABLE "app_sessions" ADD COLUMN "case_id" uuid;--> statement-breakpoint
ALTER TABLE "app_cases" ADD CONSTRAINT "app_cases_root_session_id_app_sessions_id_fk" FOREIGN KEY ("root_session_id") REFERENCES "public"."app_sessions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_session_handoffs" ADD CONSTRAINT "app_session_handoffs_case_id_app_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."app_cases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_session_handoffs" ADD CONSTRAINT "app_session_handoffs_from_session_id_app_sessions_id_fk" FOREIGN KEY ("from_session_id") REFERENCES "public"."app_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_session_handoffs" ADD CONSTRAINT "app_session_handoffs_to_session_id_app_sessions_id_fk" FOREIGN KEY ("to_session_id") REFERENCES "public"."app_sessions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_session_handoffs" ADD CONSTRAINT "app_session_handoffs_to_flow_id_app_flows_id_fk" FOREIGN KEY ("to_flow_id") REFERENCES "public"."app_flows"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_session_handoffs" ADD CONSTRAINT "app_session_handoffs_to_flow_version_id_app_flow_versions_id_fk" FOREIGN KEY ("to_flow_version_id") REFERENCES "public"."app_flow_versions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "app_session_handoffs_case_id_idx" ON "app_session_handoffs" USING btree ("case_id");--> statement-breakpoint
CREATE INDEX "app_session_handoffs_from_session_id_idx" ON "app_session_handoffs" USING btree ("from_session_id");--> statement-breakpoint
CREATE INDEX "app_session_handoffs_to_session_id_idx" ON "app_session_handoffs" USING btree ("to_session_id");--> statement-breakpoint
ALTER TABLE "app_sessions" ADD CONSTRAINT "app_sessions_case_id_app_cases_id_fk" FOREIGN KEY ("case_id") REFERENCES "public"."app_cases"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "app_sessions_case_id_idx" ON "app_sessions" USING btree ("case_id");--> statement-breakpoint
-- seed-roles.ts writes default grants only for roles it creates, so an install
-- whose roles already exist needs the new permission back-filled. On a fresh
-- install the roles do not exist yet and this inserts nothing.
INSERT INTO "admin_role_permissions" ("role_id", "permission_key")
SELECT roles.id, 'flow:handoff' FROM "admin_roles" roles
WHERE roles.id IN (
	SELECT "role_id" FROM "admin_role_permissions" WHERE "permission_key" = 'flow:webhook_trigger'
)
ON CONFLICT DO NOTHING;
