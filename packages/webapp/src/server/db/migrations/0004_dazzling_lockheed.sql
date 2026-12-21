CREATE TABLE "attachment_uploads" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"storage_config_id" text,
	"object_key" text NOT NULL,
	"filename" text NOT NULL,
	"mime_type" text DEFAULT 'application/octet-stream' NOT NULL,
	"category" text DEFAULT 'other' NOT NULL,
	"declared_size" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"expires_at" timestamp NOT NULL,
	"completed_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
DROP INDEX "kb_chunks_kb_id_idx";--> statement-breakpoint
ALTER TABLE "background_jobs" ADD COLUMN "next_run_at" timestamp;--> statement-breakpoint
ALTER TABLE "attachment_uploads" ADD CONSTRAINT "attachment_uploads_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "attachment_uploads" ADD CONSTRAINT "attachment_uploads_storage_config_id_storage_configs_id_fk" FOREIGN KEY ("storage_config_id") REFERENCES "public"."storage_configs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "attachment_uploads_user_object_key_idx" ON "attachment_uploads" USING btree ("user_id","object_key");--> statement-breakpoint
CREATE INDEX "attachment_uploads_status_expires_idx" ON "attachment_uploads" USING btree ("status","expires_at");--> statement-breakpoint
CREATE INDEX "attachment_uploads_user_created_idx" ON "attachment_uploads" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "attachments_storage_config_id_idx" ON "attachments" USING btree ("storage_config_id");--> statement-breakpoint
CREATE INDEX "conversations_updated_at_idx" ON "conversations" USING btree ("updated_at");--> statement-breakpoint
CREATE INDEX "kb_documents_kb_created_idx" ON "kb_documents" USING btree ("kb_id","created_at");--> statement-breakpoint
CREATE INDEX "kb_chunks_kb_id_idx" ON "kb_chunks" USING btree ("kb_id","id");