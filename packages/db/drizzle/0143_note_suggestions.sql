CREATE TABLE "note_suggestions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"note_id" uuid NOT NULL,
	"token_id" uuid NOT NULL,
	"content" jsonb NOT NULL,
	"reason" text NOT NULL,
	"category" text,
	"priority" text,
	"evidence" text,
	"base_version" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"closed_by" uuid,
	"closed_at" timestamp with time zone,
	"applied_version" integer,
	CONSTRAINT "note_suggestions_closed" CHECK (num_nulls("note_suggestions"."closed_by", "note_suggestions"."closed_at") = case when "note_suggestions"."status" = 'open' then 2 else 0 end),
	CONSTRAINT "note_suggestions_applied_version" CHECK (("note_suggestions"."status" = 'applied') = ("note_suggestions"."applied_version" is not null))
);
--> statement-breakpoint
ALTER TABLE "note_suggestions" ADD CONSTRAINT "note_suggestions_token_id_api_tokens_id_fk" FOREIGN KEY ("token_id") REFERENCES "public"."api_tokens"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "note_suggestions_note_status" ON "note_suggestions" USING btree ("note_id","status");