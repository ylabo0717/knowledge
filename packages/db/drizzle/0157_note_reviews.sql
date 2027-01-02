CREATE TABLE "note_reviews" (
	"id" uuid PRIMARY KEY NOT NULL,
	"note_id" uuid NOT NULL,
	"requester_id" uuid NOT NULL,
	"secret_hash" text NOT NULL,
	"agent" text NOT NULL,
	"focus" text[] NOT NULL,
	"instruction" text,
	"base_version" integer NOT NULL,
	"scope_start" integer,
	"scope_end" integer,
	"body" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"state" text DEFAULT 'running' NOT NULL,
	"ended_at" timestamp with time zone,
	"suggested" integer,
	"refused" integer,
	"failure" text,
	CONSTRAINT "note_reviews_secret_hash_unique" UNIQUE("secret_hash"),
	CONSTRAINT "note_reviews_scope" CHECK (("note_reviews"."scope_start" is null) = ("note_reviews"."scope_end" is null)),
	CONSTRAINT "note_reviews_body" CHECK (("note_reviews"."state" = 'running') = ("note_reviews"."body" is not null)),
	CONSTRAINT "note_reviews_ended" CHECK (("note_reviews"."state" = 'running') = ("note_reviews"."ended_at" is null)),
	CONSTRAINT "note_reviews_outcome" CHECK (num_nonnulls("note_reviews"."suggested", "note_reviews"."refused") = case when "note_reviews"."state" = 'done' then 2 else 0 end and ("note_reviews"."state" = 'failed') = ("note_reviews"."failure" is not null))
);
--> statement-breakpoint
ALTER TABLE "note_reviews" ADD CONSTRAINT "note_reviews_requester_id_users_id_fk" FOREIGN KEY ("requester_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "note_reviews_latest" ON "note_reviews" USING btree ("note_id","requester_id","created_at","id");--> statement-breakpoint
CREATE UNIQUE INDEX "note_reviews_running" ON "note_reviews" USING btree ("note_id","requester_id") WHERE state = 'running';