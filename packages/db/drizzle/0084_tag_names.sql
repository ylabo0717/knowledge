ALTER TABLE "search_documents" RENAME COLUMN "tags" TO "tag_keys";--> statement-breakpoint
ALTER TABLE "tags" RENAME COLUMN "name" TO "key";--> statement-breakpoint
ALTER TABLE "tags" DROP CONSTRAINT "tags_name_unique";--> statement-breakpoint
-- 前から付いているタグとフォローは、小文字にそろえた表記しか残っていないので、それをそのまま付けた人の表記にする
ALTER TABLE "note_tags" ADD COLUMN "name" text;--> statement-breakpoint
UPDATE "note_tags" SET "name" = "tags"."key" FROM "tags" WHERE "tags"."id" = "note_tags"."tag_id";--> statement-breakpoint
ALTER TABLE "note_tags" ALTER COLUMN "name" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "notes" ADD COLUMN "tag_keys" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
UPDATE "notes" SET "tag_keys" = "tags" WHERE "tags" <> '{}';--> statement-breakpoint
ALTER TABLE "tag_follows" ADD COLUMN "name" text;--> statement-breakpoint
UPDATE "tag_follows" SET "name" = "tag";--> statement-breakpoint
ALTER TABLE "tag_follows" ALTER COLUMN "name" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "tags" ADD CONSTRAINT "tags_key_unique" UNIQUE("key");