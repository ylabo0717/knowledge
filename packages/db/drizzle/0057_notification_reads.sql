ALTER TYPE "public"."notification_outcome" ADD VALUE 'expired';--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "seen_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "read_at" timestamp with time zone;--> statement-breakpoint
-- 画面の一覧がなかった間の通知はメールで知らせているので、見て読んだことにする（ベルに過去の分の数を出さない）
UPDATE "notifications" SET "seen_at" = now(), "read_at" = now();--> statement-breakpoint
CREATE INDEX "notifications_recipient" ON "notifications" USING btree ("recipient_id","created_at","id");--> statement-breakpoint
CREATE INDEX "notifications_unseen" ON "notifications" USING btree ("recipient_id") WHERE "notifications"."seen_at" is null;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_read_is_seen" CHECK ("notifications"."read_at" is null or "notifications"."seen_at" is not null);