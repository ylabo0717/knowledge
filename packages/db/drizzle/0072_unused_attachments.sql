CREATE TABLE "revision_attachments" (
	"revision_id" uuid NOT NULL,
	"attachment_id" uuid NOT NULL,
	CONSTRAINT "revision_attachments_revision_id_attachment_id_pk" PRIMARY KEY("revision_id","attachment_id")
);
--> statement-breakpoint
ALTER TABLE "attachments" ADD COLUMN "unused_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "revision_attachments" ADD CONSTRAINT "revision_attachments_revision_id_note_revisions_id_fk" FOREIGN KEY ("revision_id") REFERENCES "public"."note_revisions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "revision_attachments_attachment" ON "revision_attachments" USING btree ("attachment_id");--> statement-breakpoint
-- いままでの版が使うファイルを写す（ID の取り出し方は中核の FILE_ID_PATTERN と同じ）。写さないと、過去の版だけが使うファイルを消してしまう
INSERT INTO "revision_attachments" ("revision_id", "attachment_id")
SELECT DISTINCT r."id", lower(m[1])::uuid
FROM "note_revisions" r,
	LATERAL regexp_matches(r."body", '/files/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/', 'gi') m;
