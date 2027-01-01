ALTER TABLE "notes" ADD COLUMN "audience_widened_at" timestamp with time zone;--> statement-breakpoint
-- 前から公開していたノートに、あとから公開範囲を変えた分。読める人を増やしたかは残っていないので、変えたものはすべて入れる
-- （入れないと、読めるようになったのにまだ読んでいないノートが「未読」から消える）
UPDATE "notes" SET "audience_widened_at" = "changed"."at"
FROM (
	SELECT "note_id", max("at") AS "at" FROM "note_changes" WHERE "kind" = 'visibility' GROUP BY "note_id"
) AS "changed"
WHERE "changed"."note_id" = "notes"."id";
