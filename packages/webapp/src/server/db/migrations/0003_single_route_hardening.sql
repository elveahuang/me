-- 兼容历史数据清理：若库中已存在 (user_id, object_key) 重复附件行，保留最早一行后再建唯一索引。
DELETE FROM "attachments" a
USING "attachments" b
WHERE a."user_id" = b."user_id"
  AND a."object_key" = b."object_key"
  AND (a."created_at" > b."created_at" OR (a."created_at" = b."created_at" AND a."id" > b."id"));--> statement-breakpoint

CREATE UNIQUE INDEX IF NOT EXISTS "attachments_user_object_key_idx" ON "attachments" USING btree ("user_id","object_key");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "attachments_user_created_idx" ON "attachments" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "conversations_user_updated_idx" ON "conversations" USING btree ("user_id","updated_at");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "orders_user_created_idx" ON "orders" USING btree ("user_id","created_at");--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN IF NOT EXISTS "client_message_id" text;--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "messages_conversation_client_message_idx" ON "messages" USING btree ("conversation_id","client_message_id");--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "background_jobs" (
    "id" text PRIMARY KEY NOT NULL,
    "type" text NOT NULL,
    "payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
    "status" text DEFAULT 'pending' NOT NULL,
    "attempts" integer DEFAULT 0 NOT NULL,
    "max_attempts" integer DEFAULT 3 NOT NULL,
    "lease_until" timestamp,
    "lease_token" text,
    "last_error" text,
    "result" jsonb,
    "created_at" timestamp DEFAULT now() NOT NULL,
    "updated_at" timestamp DEFAULT now() NOT NULL
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "background_jobs_status_lease_idx" ON "background_jobs" USING btree ("status","lease_until");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "background_jobs_type_idx" ON "background_jobs" USING btree ("type");--> statement-breakpoint
ALTER TABLE "background_jobs" ADD COLUMN IF NOT EXISTS "lease_token" text;--> statement-breakpoint
ALTER TABLE "background_jobs" ADD COLUMN IF NOT EXISTS "result" jsonb;
