CREATE TABLE "note_daily_stats" (
	"note_id" uuid NOT NULL,
	"owner_id" uuid NOT NULL,
	"day" date NOT NULL,
	"readers" integer NOT NULL,
	"ai_references" integer NOT NULL,
	CONSTRAINT "note_daily_stats_note_id_day_pk" PRIMARY KEY("note_id","day")
);
--> statement-breakpoint
CREATE INDEX "note_daily_stats_owner_day" ON "note_daily_stats" USING btree ("owner_id","day");