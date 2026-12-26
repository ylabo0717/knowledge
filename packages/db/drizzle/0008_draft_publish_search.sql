-- 索引には公開中の版だけを入れる。いままでの索引は下書きの内容なので、公開中の版から作り直す
DELETE FROM "search_documents";--> statement-breakpoint
ALTER TABLE "search_documents" ALTER COLUMN "revision" SET NOT NULL;--> statement-breakpoint
INSERT INTO "search_documents" ("note_id", "owner_id", "visibility", "title", "body", "tags", "revision", "updated_at")
SELECT n."id", n."owner_id", n."visibility", r."title", r."body",
  coalesce((SELECT array_agg(t."name" ORDER BY t."name") FROM "note_tags" nt JOIN "tags" t ON t."id" = nt."tag_id" WHERE nt."note_id" = n."id"), '{}'),
  r."number", n."published_at"
FROM "notes" n JOIN "note_revisions" r ON r."id" = n."published_revision_id"
WHERE n."deleted_at" IS NULL;
