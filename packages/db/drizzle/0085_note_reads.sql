CREATE TABLE "note_reads" (
	"user_id" uuid NOT NULL,
	"note_id" uuid NOT NULL,
	CONSTRAINT "note_reads_user_id_note_id_pk" PRIMARY KEY("user_id","note_id")
);
--> statement-breakpoint
CREATE INDEX "note_reads_note" ON "note_reads" USING btree ("note_id");--> statement-breakpoint
-- すでに画面で読んだノートが、すべて未読に戻らないようにする。トークンでの取得は、本人が読んだとは限らないので使わない
INSERT INTO "note_reads" ("user_id", "note_id")
SELECT DISTINCT "viewer_id", "note_id" FROM "note_views" WHERE "channel" = 'web'
ON CONFLICT DO NOTHING;
