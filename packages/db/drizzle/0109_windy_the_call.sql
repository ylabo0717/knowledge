ALTER TABLE "feed_items" ADD COLUMN "shared" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- 前からある項目は、ほかの人に見せた版のものを、公開ノートの項目とする
UPDATE "feed_items" SET "shared" = true FROM "note_revisions" WHERE "note_revisions"."id" = "feed_items"."revision_id" AND "note_revisions"."shared_chars_added" IS NOT NULL;
