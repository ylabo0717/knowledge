CREATE TABLE "bookmarks" (
	"user_id" uuid NOT NULL,
	"note_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bookmarks_user_id_note_id_pk" PRIMARY KEY("user_id","note_id")
);
--> statement-breakpoint
CREATE INDEX "bookmarks_user_newest" ON "bookmarks" USING btree ("user_id","created_at","note_id");--> statement-breakpoint
CREATE INDEX "bookmarks_note" ON "bookmarks" USING btree ("note_id");