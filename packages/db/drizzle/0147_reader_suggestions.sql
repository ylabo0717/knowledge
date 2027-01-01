ALTER TABLE "note_suggestions" ALTER COLUMN "token_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "note_suggestions" ALTER COLUMN "reason" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "note_suggestions" ALTER COLUMN "base_version" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "note_suggestions" ADD COLUMN "reader_id" uuid;--> statement-breakpoint
ALTER TABLE "note_suggestions" ADD COLUMN "revision" integer;--> statement-breakpoint
ALTER TABLE "note_suggestions" ADD CONSTRAINT "note_suggestions_reader_id_users_id_fk" FOREIGN KEY ("reader_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "note_suggestions" ADD CONSTRAINT "note_suggestions_sender" CHECK (case when "note_suggestions"."reader_id" is null then num_nulls("note_suggestions"."token_id", "note_suggestions"."base_version", "note_suggestions"."reason") = 0 and "note_suggestions"."revision" is null else num_nonnulls("note_suggestions"."token_id", "note_suggestions"."base_version") = 0 and "note_suggestions"."revision" is not null end);