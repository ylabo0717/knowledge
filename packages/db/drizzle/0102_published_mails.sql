CREATE TYPE "public"."published_mails" AS ENUM('all', 'following', 'off');--> statement-breakpoint
ALTER TYPE "public"."notification_kind" ADD VALUE 'published';--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "mail_on_published" "published_mails" DEFAULT 'all' NOT NULL;--> statement-breakpoint
CREATE INDEX "notifications_note" ON "notifications" USING btree ("note_id","recipient_id");