-- data-impact: preserved — adds nullable columns, and one NOT NULL column with a default of []; existing rows are kept and read as unhashed / carrying nothing
ALTER TABLE "app_session_uploads" ADD COLUMN "sha256" text;--> statement-breakpoint
ALTER TABLE "app_session_uploads" ADD COLUMN "handed_off_from_upload_id" uuid;--> statement-breakpoint
ALTER TABLE "app_session_handoffs" ADD COLUMN "carried_documents" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "app_session_uploads" ADD CONSTRAINT "app_session_uploads_handed_off_from_fk" FOREIGN KEY ("handed_off_from_upload_id") REFERENCES "public"."app_session_uploads"("id") ON DELETE set null ON UPDATE no action;