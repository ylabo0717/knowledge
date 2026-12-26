CREATE TYPE "public"."feed_kind" AS ENUM('new', 'update');--> statement-breakpoint
CREATE TABLE "feed_items" (
	"revision_id" uuid PRIMARY KEY NOT NULL,
	"note_id" uuid NOT NULL,
	"kind" "feed_kind" NOT NULL,
	"author_type" "author_type" NOT NULL,
	"at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE INDEX "feed_items_newest" ON "feed_items" USING btree ("at","revision_id");
