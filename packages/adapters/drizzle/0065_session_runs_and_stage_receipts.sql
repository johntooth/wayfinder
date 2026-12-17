CREATE TABLE "app_extraction_stage_receipts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"stage" text NOT NULL,
	"source_sha256" text NOT NULL,
	"stage_config_digest" text NOT NULL,
	"model" text NOT NULL,
	"output_digest" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "app_extraction_runs" ADD COLUMN "session_id" uuid;--> statement-breakpoint
ALTER TABLE "app_extraction_runs" ADD COLUMN "node_id" uuid;--> statement-breakpoint
ALTER TABLE "app_extraction_runs" ADD COLUMN "stages" jsonb;--> statement-breakpoint
ALTER TABLE "app_extraction_runs" ADD COLUMN "model_stamp" jsonb;--> statement-breakpoint
ALTER TABLE "app_extraction_stage_receipts" ADD CONSTRAINT "app_extraction_stage_receipts_run_id_app_extraction_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."app_extraction_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "app_extraction_stage_receipts_document_stage_idx" ON "app_extraction_stage_receipts" USING btree ("document_id","stage");--> statement-breakpoint
CREATE INDEX "app_extraction_stage_receipts_run_id_idx" ON "app_extraction_stage_receipts" USING btree ("run_id");--> statement-breakpoint
CREATE INDEX "app_extraction_stage_receipts_match_idx" ON "app_extraction_stage_receipts" USING btree ("source_sha256","stage","stage_config_digest");--> statement-breakpoint
ALTER TABLE "app_extraction_runs" ADD CONSTRAINT "app_extraction_runs_session_id_app_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."app_sessions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "app_extraction_runs_session_id_idx" ON "app_extraction_runs" USING btree ("session_id");