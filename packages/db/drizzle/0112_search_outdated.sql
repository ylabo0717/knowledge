ALTER TABLE "search_documents" ADD COLUMN "outdated" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- 索引はイベントを受けて作り直すだけなので、すでに「この情報は古い」としてあるノートの印を写しておく
UPDATE "search_documents" SET "outdated" = true FROM "notes" WHERE "notes"."id" = "search_documents"."note_id" AND "notes"."status" = 'outdated';
