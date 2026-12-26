-- 索引に、索引に入れた版の見出しを写す（検索の結果に、一致したところを含む節を添えるため）。いままでの行は、同じ版の見出し
-- （公開したときに書いたもの）で埋める。見出しのない版の行は、見出しのない本文として扱う（公開し直して配ると入る）
ALTER TABLE "search_documents" ADD COLUMN "headings" jsonb;--> statement-breakpoint
UPDATE "search_documents" d SET "headings" = r."headings"
FROM "note_revisions" r WHERE r."note_id" = d."note_id" AND r."number" = d."revision";--> statement-breakpoint
UPDATE "search_documents" SET "headings" = '[]'::jsonb WHERE "headings" IS NULL;--> statement-breakpoint
ALTER TABLE "search_documents" ALTER COLUMN "headings" SET NOT NULL;
