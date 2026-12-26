CREATE TYPE "public"."note_body" AS ENUM('draft', 'published');--> statement-breakpoint
ALTER TABLE "note_attachments" DROP CONSTRAINT "note_attachments_note_id_attachment_id_pk";--> statement-breakpoint
-- 使う本文（下書きか公開中の版）を分けて記録する。いまの行には区別がないので消し、列を足してから本文から作り直す
DELETE FROM "note_attachments";--> statement-breakpoint
ALTER TABLE "note_attachments" ADD COLUMN "used_in" "note_body" NOT NULL;--> statement-breakpoint
ALTER TABLE "note_attachments" ADD CONSTRAINT "note_attachments_note_id_attachment_id_used_in_pk" PRIMARY KEY("note_id","attachment_id","used_in");--> statement-breakpoint
-- 下書きと公開中の版の本文の /files/{ID}/ の ID を、小文字にそろえて入れる（attachmentIdsIn と同じ形）。ゴミ箱のノートも、完全に消すまで入れておく
INSERT INTO "note_attachments" ("note_id", "attachment_id", "used_in")
SELECT n."id", lower(m[1])::uuid, 'draft'::"note_body"
FROM "notes" n,
	regexp_matches(n."body", '/files/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/', 'gi') m
UNION
SELECT n."id", lower(m[1])::uuid, 'published'::"note_body"
FROM "notes" n
	JOIN "note_revisions" r ON r."id" = n."published_revision_id",
	regexp_matches(r."body", '/files/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/', 'gi') m;
