ALTER TYPE "public"."notification_kind" ADD VALUE 'invited' BEFORE 'like';--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "mail_on_invited" boolean DEFAULT true NOT NULL;