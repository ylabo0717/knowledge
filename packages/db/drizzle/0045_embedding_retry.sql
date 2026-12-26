ALTER TABLE "search_embedding_pending" ADD COLUMN "initial" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- 作っている途中の世代があれば、いままでの予約をその初期構築の対象とみなす（どれが対象か分からないので、作り終える前に使い始めないようにする）
UPDATE "search_embedding_pending" SET "initial" = true
  WHERE EXISTS (SELECT 1 FROM "search_embedding_generations" WHERE "built_at" IS NULL);--> statement-breakpoint
ALTER TABLE "search_embedding_pending" ADD COLUMN "reserved_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "search_embedding_pending" ADD COLUMN "attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "search_embedding_pending" ADD COLUMN "next_attempt_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "search_embedding_pending" ADD COLUMN "last_error" text;--> statement-breakpoint
ALTER TABLE "search_embedding_pending" ADD COLUMN "quarantined_at" timestamp with time zone;