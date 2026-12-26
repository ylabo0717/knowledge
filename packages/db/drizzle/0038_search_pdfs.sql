-- 添付した PDF の文字でも探す（GET /search の target=withPdf）。検索のモジュールに、読み終えて文字のある PDF の文字の写しと、
-- ノートの索引の行ごとに、公開中の版の本文が使う持ち主の PDF の ID を持たせる
CREATE TABLE "search_attachments" (
	"attachment_id" uuid PRIMARY KEY NOT NULL,
	"filename" text NOT NULL,
	"text" text NOT NULL
);
--> statement-breakpoint
-- 受け取る側を後から足したので、それまでに読み終えた PDF のうち文字のある（空白だけでない）ものを、添付のモジュールの表から写す
INSERT INTO "search_attachments" ("attachment_id", "filename", "text")
SELECT "id", "filename", "extracted_text" FROM "attachments"
WHERE "content_type" = 'application/pdf' AND "extracted_text" ~ '\S';--> statement-breakpoint
ALTER TABLE "search_documents" ADD COLUMN "pdf_ids" uuid[];--> statement-breakpoint
-- いままでの索引の行の本文（索引に入れた公開中の版）の /files/{ID}/ のうち、ノートの持ち主がアップロードした PDF の ID を、
-- 本文に出てくる順に入れる（attachmentIdsIn と同じく、ID は小文字にそろえ、同じ ID は最初の 1 つだけ）
UPDATE "search_documents" d SET "pdf_ids" = coalesce((
	SELECT array_agg(f."id" ORDER BY f."first")
	FROM (
		SELECT lower(m."found"[1])::uuid AS "id", min(m."position") AS "first"
		FROM regexp_matches(d."body", '/files/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/', 'gi')
			WITH ORDINALITY AS m("found", "position")
		GROUP BY 1
	) f
	JOIN "attachments" a ON a."id" = f."id"
	WHERE a."uploader_id" = d."owner_id" AND a."content_type" = 'application/pdf'
), '{}');--> statement-breakpoint
ALTER TABLE "search_documents" ALTER COLUMN "pdf_ids" SET NOT NULL;--> statement-breakpoint
CREATE INDEX "search_attachments_text_bigm" ON "search_attachments" USING gin (lower("text") gin_bigm_ops);--> statement-breakpoint
CREATE INDEX "search_documents_pdf_ids" ON "search_documents" USING gin ("pdf_ids");
