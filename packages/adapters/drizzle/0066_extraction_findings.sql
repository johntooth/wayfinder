CREATE TABLE "app_extraction_findings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"statement" text NOT NULL,
	"record_ids" uuid[] NOT NULL,
	"evidence" jsonb NOT NULL,
	"computed_basis" jsonb NOT NULL,
	"coverage" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "app_extraction_findings" ADD CONSTRAINT "app_extraction_findings_run_id_app_extraction_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."app_extraction_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "app_extraction_findings_run_id_idx" ON "app_extraction_findings" USING btree ("run_id");