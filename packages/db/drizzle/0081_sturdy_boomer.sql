ALTER TYPE "public"."notification_kind" ADD VALUE 'shared' BEFORE 'like';--> statement-breakpoint
ALTER TYPE "public"."visibility" ADD VALUE 'restricted' BEFORE 'private';--> statement-breakpoint
CREATE TABLE "note_readers" (
	"note_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	CONSTRAINT "note_readers_note_id_user_id_pk" PRIMARY KEY("note_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "search_documents" ADD COLUMN "reader_ids" uuid[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "mail_on_shared" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "note_readers" ADD CONSTRAINT "note_readers_note_id_notes_id_fk" FOREIGN KEY ("note_id") REFERENCES "public"."notes"("id") ON DELETE no action ON UPDATE no action;