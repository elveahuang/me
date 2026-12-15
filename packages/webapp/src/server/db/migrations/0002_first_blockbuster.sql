CREATE EXTENSION IF NOT EXISTS "vector";--> statement-breakpoint
ALTER TABLE "kb_chunks" ALTER COLUMN "embedding" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "kb_chunks" ALTER COLUMN "embedding" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "kb_chunks" ALTER COLUMN "embedding" SET DATA TYPE vector USING (
    CASE
        WHEN jsonb_typeof("embedding") = 'array' AND jsonb_array_length("embedding") > 0
        THEN ("embedding"::text)::vector
        ELSE NULL
    END
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "kb_chunks_embedding_hnsw_1536_idx" ON "kb_chunks" USING hnsw (("embedding"::vector(1536)) vector_cosine_ops) WHERE "embedding" IS NOT NULL AND vector_dims("embedding") = 1536;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "kb_chunks_embedding_hnsw_1024_idx" ON "kb_chunks" USING hnsw (("embedding"::vector(1024)) vector_cosine_ops) WHERE "embedding" IS NOT NULL AND vector_dims("embedding") = 1024;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "refund_no" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "refund_reason" text;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "refunded_at" timestamp;