CREATE TABLE "peer_review_attachments" (
	"manuscript_id" uuid NOT NULL,
	"attachment_id" uuid NOT NULL,
	CONSTRAINT "peer_review_attachments_manuscript_id_attachment_id_pk" PRIMARY KEY("manuscript_id","attachment_id")
);
--> statement-breakpoint
CREATE TABLE "peer_review_manuscripts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"note_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"html" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "peer_reviews" (
	"id" uuid PRIMARY KEY NOT NULL,
	"manuscript_id" uuid NOT NULL,
	"owner_id" uuid NOT NULL,
	"reviewer_id" uuid NOT NULL,
	"message" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"confirmed_at" timestamp with time zone,
	"canceled_at" timestamp with time zone,
	CONSTRAINT "peer_reviews_other" CHECK ("peer_reviews"."reviewer_id" <> "peer_reviews"."owner_id")
);
--> statement-breakpoint
ALTER TABLE "note_suggestions" DROP CONSTRAINT "note_suggestions_sender";--> statement-breakpoint
ALTER TABLE "note_suggestions" ADD COLUMN "peer_review_id" uuid;--> statement-breakpoint
ALTER TABLE "peer_review_attachments" ADD CONSTRAINT "peer_review_attachments_manuscript_id_peer_review_manuscripts_id_fk" FOREIGN KEY ("manuscript_id") REFERENCES "public"."peer_review_manuscripts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "peer_reviews" ADD CONSTRAINT "peer_reviews_manuscript_id_peer_review_manuscripts_id_fk" FOREIGN KEY ("manuscript_id") REFERENCES "public"."peer_review_manuscripts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "peer_reviews" ADD CONSTRAINT "peer_reviews_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "peer_reviews" ADD CONSTRAINT "peer_reviews_reviewer_id_users_id_fk" FOREIGN KEY ("reviewer_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "peer_review_attachments_attachment" ON "peer_review_attachments" USING btree ("attachment_id");--> statement-breakpoint
CREATE UNIQUE INDEX "peer_review_manuscripts_version" ON "peer_review_manuscripts" USING btree ("note_id","version");--> statement-breakpoint
CREATE UNIQUE INDEX "peer_reviews_active" ON "peer_reviews" USING btree ("manuscript_id","reviewer_id","owner_id") WHERE canceled_at is null;--> statement-breakpoint
CREATE INDEX "peer_reviews_manuscript" ON "peer_reviews" USING btree ("manuscript_id");--> statement-breakpoint
CREATE INDEX "peer_reviews_received" ON "peer_reviews" USING btree ("reviewer_id","created_at") WHERE canceled_at is null;--> statement-breakpoint
ALTER TABLE "note_suggestions" ADD CONSTRAINT "note_suggestions_sender" CHECK (case
        when "note_suggestions"."peer_review_id" is not null then num_nonnulls("note_suggestions"."reader_id", "note_suggestions"."reviewer_id", "note_suggestions"."review_agent", "note_suggestions"."revision") = 0 and "note_suggestions"."base_version" is not null and ("note_suggestions"."reason" is not null or "note_suggestions"."content" ->> 'replacement' is not null)
        when "note_suggestions"."reader_id" is not null then num_nonnulls("note_suggestions"."token_id", "note_suggestions"."reviewer_id", "note_suggestions"."review_agent", "note_suggestions"."base_version") = 0 and "note_suggestions"."revision" is not null
        when "note_suggestions"."reviewer_id" is not null then num_nonnulls("note_suggestions"."token_id", "note_suggestions"."revision") = 0 and num_nulls("note_suggestions"."review_agent", "note_suggestions"."base_version", "note_suggestions"."reason") = 0
        else num_nonnulls("note_suggestions"."review_agent", "note_suggestions"."revision") = 0 and num_nulls("note_suggestions"."token_id", "note_suggestions"."base_version", "note_suggestions"."reason") = 0
      end);