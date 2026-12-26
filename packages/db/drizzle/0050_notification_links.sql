ALTER TYPE "public"."notification_kind" ADD VALUE 'link';--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "linked_note_ids" uuid[];--> statement-breakpoint
CREATE INDEX "notifications_links" ON "notifications" USING btree ("note_id") WHERE "notifications"."linked_note_ids" is not null;