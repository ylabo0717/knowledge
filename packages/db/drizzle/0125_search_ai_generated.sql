ALTER TABLE "search_documents" ADD COLUMN "ai_generated" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- 索引はイベントを受けて作り直すだけなので、すでに公開してあるノートの印は、索引に入れた版から写しておく
UPDATE "search_documents" SET "ai_generated" = true FROM "note_revisions" WHERE "note_revisions"."note_id" = "search_documents"."note_id" AND "note_revisions"."number" = "search_documents"."revision" AND "note_revisions"."ai_generated";
