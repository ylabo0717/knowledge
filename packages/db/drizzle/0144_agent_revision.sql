ALTER TABLE "note_revisions" ADD COLUMN "agent_revision" integer;--> statement-breakpoint
-- すでにある版は、それまでのいちばん新しい AI の版の番号にする。どの版に戻したかは記録がないので、戻して消した AI の版も残っているとするが、次に公開すれば消える
UPDATE "note_revisions" AS r SET "agent_revision" = a."number"
FROM (
  SELECT "id", max("number") FILTER (WHERE "author_type" = 'agent') OVER (PARTITION BY "note_id" ORDER BY "number") AS "number"
  FROM "note_revisions"
) AS a
WHERE a."id" = r."id" AND a."number" IS NOT NULL;
