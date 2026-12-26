CREATE TYPE "public"."view_channel" AS ENUM('web', 'api', 'mcp');--> statement-breakpoint
CREATE TABLE "note_views" (
	"note_id" uuid NOT NULL,
	"owner_id" uuid NOT NULL,
	"viewer_id" uuid NOT NULL,
	"day" date NOT NULL,
	"channel" "view_channel" NOT NULL,
	"token_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "note_views_note_id_viewer_id_day_channel_pk" PRIMARY KEY("note_id","viewer_id","day","channel"),
	CONSTRAINT "note_views_token_by_channel" CHECK (("note_views"."channel" = 'web') = ("note_views"."token_id" is null))
);
--> statement-breakpoint
CREATE INDEX "note_views_day" ON "note_views" USING btree ("day");