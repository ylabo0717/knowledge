CREATE TYPE "public"."notification_kind" AS ENUM('comment', 'reply', 'like');--> statement-breakpoint
CREATE TYPE "public"."notification_outcome" AS ENUM('sent', 'dropped');--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" uuid PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"recipient_id" uuid NOT NULL,
	"kind" "notification_kind" NOT NULL,
	"note_id" uuid NOT NULL,
	"actor_id" uuid NOT NULL,
	"comment_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"postponed_at" timestamp with time zone,
	"outcome" "notification_outcome",
	"finished_at" timestamp with time zone,
	CONSTRAINT "notifications_key_unique" UNIQUE("key"),
	CONSTRAINT "notifications_finished" CHECK (("notifications"."outcome" is null) = ("notifications"."finished_at" is null))
);
--> statement-breakpoint
CREATE INDEX "notifications_pending" ON "notifications" USING btree ("postponed_at" NULLS FIRST,"created_at","id") WHERE "notifications"."outcome" is null;