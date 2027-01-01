ALTER TABLE "note_suggestions" DROP CONSTRAINT "note_suggestions_sender";--> statement-breakpoint
ALTER TABLE "note_suggestions" ADD COLUMN "reviewer_id" uuid;--> statement-breakpoint
ALTER TABLE "note_suggestions" ADD COLUMN "review_agent" text;--> statement-breakpoint
ALTER TABLE "note_suggestions" ADD CONSTRAINT "note_suggestions_reviewer_id_users_id_fk" FOREIGN KEY ("reviewer_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "note_suggestions" ADD CONSTRAINT "note_suggestions_sender" CHECK (case
        when "note_suggestions"."reader_id" is not null then num_nonnulls("note_suggestions"."token_id", "note_suggestions"."reviewer_id", "note_suggestions"."review_agent", "note_suggestions"."base_version") = 0 and "note_suggestions"."revision" is not null
        when "note_suggestions"."reviewer_id" is not null then num_nonnulls("note_suggestions"."token_id", "note_suggestions"."revision") = 0 and num_nulls("note_suggestions"."review_agent", "note_suggestions"."base_version", "note_suggestions"."reason") = 0
        else num_nonnulls("note_suggestions"."review_agent", "note_suggestions"."revision") = 0 and num_nulls("note_suggestions"."token_id", "note_suggestions"."base_version", "note_suggestions"."reason") = 0
      end);