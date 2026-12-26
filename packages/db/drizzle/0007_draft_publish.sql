-- 「共有する」を「公開する」に置き換える。値の名前だけを変え、記録した版はそのまま残す
ALTER TYPE "public"."revision_trigger" RENAME VALUE 'share' TO 'publish';--> statement-breakpoint
DROP INDEX "notes_updated";--> statement-breakpoint
ALTER TABLE "note_revisions" ALTER COLUMN "feed_worthy" SET DEFAULT false;--> statement-breakpoint
ALTER TABLE "note_revisions" ADD COLUMN "rendered_html" text NOT NULL DEFAULT '';--> statement-breakpoint
ALTER TABLE "note_revisions" ALTER COLUMN "rendered_html" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "notes" ADD COLUMN "published_revision_id" uuid;--> statement-breakpoint
ALTER TABLE "notes" ADD COLUMN "published_at" timestamp with time zone;--> statement-breakpoint
-- これまでは最新の版がほかの人に見えていたので、それを公開中の版とする。変換済みの HTML は、本文が下書きと同じ版にだけ写す
UPDATE "notes" SET "published_revision_id" = "current_revision_id", "published_at" = "updated_at" WHERE "current_revision_id" IS NOT NULL;--> statement-breakpoint
UPDATE "note_revisions" r SET "rendered_html" = n."rendered_html" FROM "notes" n WHERE n."current_revision_id" = r."id" AND n."body" = r."body";--> statement-breakpoint
-- タグは公開中の版のものだけにする。まだ公開していないノートのタグは外す
DELETE FROM "note_tags" t USING "notes" n WHERE n."id" = t."note_id" AND n."published_revision_id" IS NULL;--> statement-breakpoint
CREATE INDEX "notes_listed" ON "notes" USING btree (coalesce("published_at", "updated_at"),"id");
