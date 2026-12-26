ALTER TABLE "notes" ADD COLUMN "first_published_at" timestamp with time zone;--> statement-breakpoint
-- 公開済みのノートに、初めて公開した日時を入れる。公開の記録のうち最初のものにする（記録がなければ、最後に公開した日時）
UPDATE "notes" SET "first_published_at" = coalesce("first"."at", "notes"."published_at")
FROM "notes" AS "published" LEFT JOIN (
	SELECT "note_id", min("at") AS "at" FROM "note_changes" WHERE "kind" = 'publish' GROUP BY "note_id"
) AS "first" ON "first"."note_id" = "published"."id"
WHERE "published"."id" = "notes"."id" AND "notes"."published_revision_id" IS NOT NULL;
