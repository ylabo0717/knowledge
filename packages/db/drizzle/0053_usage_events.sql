CREATE TYPE "public"."usage_kind" AS ENUM('search', 'search_open', 'note_open', 'publish_check', 'stumble');--> statement-breakpoint
CREATE TABLE "usage_events" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid,
	"channel" "view_channel" NOT NULL,
	"kind" "usage_kind" NOT NULL,
	"day" date NOT NULL,
	"note_id" uuid,
	"search_id" uuid,
	"seconds" integer,
	"detail" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "usage_events_day" ON "usage_events" USING btree ("day");