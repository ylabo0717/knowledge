CREATE TABLE "note_attachment_writers" (
	"note_id" uuid NOT NULL,
	"attachment_id" uuid NOT NULL,
	"writer_id" uuid NOT NULL,
	CONSTRAINT "note_attachment_writers_note_id_attachment_id_writer_id_pk" PRIMARY KEY("note_id","attachment_id","writer_id")
);--> statement-breakpoint
-- これまで本文を書けたのは持ち主だけなので、いまの本文と過去の版が使うファイルは、どれも持ち主が書き入れたものにする
INSERT INTO "note_attachment_writers" ("note_id", "attachment_id", "writer_id")
SELECT "notes"."id", "note_attachments"."attachment_id", "notes"."owner_id"
FROM "note_attachments" INNER JOIN "notes" ON "notes"."id" = "note_attachments"."note_id"
UNION
SELECT "notes"."id", "revision_attachments"."attachment_id", "notes"."owner_id"
FROM "revision_attachments"
INNER JOIN "note_revisions" ON "note_revisions"."id" = "revision_attachments"."revision_id"
INNER JOIN "notes" ON "notes"."id" = "note_revisions"."note_id";
