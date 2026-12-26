-- PDF だけだった中身の読み取りを、Office・HTML・テキストにも広げる。列は作り直さず名前を替え、読んだ結果を残す
ALTER TABLE "attachments" RENAME COLUMN "pdf_read_at" TO "content_read_at";--> statement-breakpoint
ALTER TABLE "search_documents" RENAME COLUMN "pdf_ids" TO "attachment_ids";--> statement-breakpoint
ALTER TABLE "attachments" DROP CONSTRAINT "attachments_pdf_read";--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_content_read" CHECK ("attachments"."extracted_text" is null and "attachments"."page_count" is null or "attachments"."content_read_at" is not null and "attachments"."extracted_text" is not null and ("attachments"."page_count" is not null) = ("attachments"."content_type" = 'application/pdf'));--> statement-breakpoint
DROP INDEX "attachments_pending_pdfs";--> statement-breakpoint
CREATE INDEX "attachments_pending_contents" ON "attachments" USING btree ("content_type","created_at","id") WHERE "attachments"."content_read_at" is null;--> statement-breakpoint
ALTER INDEX "search_documents_pdf_ids" RENAME TO "search_documents_attachment_ids";--> statement-breakpoint
-- 文字があるかは、文字の長さで決めるようにした（中核の normalizeContentText が、空白だけの文字を空にする）。前に読んだ文字のない PDF は、
-- ページの区切りの改行だけを持つので、同じく空にする
UPDATE "attachments" SET "extracted_text" = '' WHERE "extracted_text" <> '' AND btrim("extracted_text", E'\n') = '';--> statement-breakpoint
-- PDF だけでなく、中身を読む種類（中核の READABLE_CONTENT_TYPES）すべての ID を入れ直す。0038 と同じく、索引に入れた本文の /files/{ID}/ のうち、
-- ノートの持ち主がアップロードしたものを、本文に出てくる順に入れる。ファイルの文字は、ジョブ処理がまだ読んでいないファイルとして読み、索引に入れる
UPDATE "search_documents" d SET "attachment_ids" = coalesce((
	SELECT array_agg(f."id" ORDER BY f."first")
	FROM (
		SELECT lower(m."found"[1])::uuid AS "id", min(m."position") AS "first"
		FROM regexp_matches(d."body", '/files/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/', 'gi')
			WITH ORDINALITY AS m("found", "position")
		GROUP BY 1
	) f
	JOIN "attachments" a ON a."id" = f."id"
	WHERE a."uploader_id" = d."owner_id" AND a."content_type" IN (
		'application/pdf',
		'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
		'application/vnd.openxmlformats-officedocument.presentationml.presentation',
		'text/html',
		'text/plain'
	)
), '{}');--> statement-breakpoint
-- まだ配っていないイベントと隔離したイベントも、新しい名前で受け取れるようにする
UPDATE "outbox_events" SET "type" = 'attachment.content_read' WHERE "type" = 'attachment.pdf_read';--> statement-breakpoint
-- ジョブのキューも名前を替えた。古い名前の定期実行を残すと、受け取る処理のないジョブが毎分たまるので消す（表はジョブ処理が最初の起動で作るので、なければ何もしない）
DO $$ BEGIN
	IF to_regclass('pgboss.schedule') IS NOT NULL THEN
		DELETE FROM pgboss.schedule WHERE name = 'attachments.read-pdfs';
	END IF;
END $$;
