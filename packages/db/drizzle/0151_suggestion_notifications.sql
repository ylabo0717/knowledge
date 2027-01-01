ALTER TYPE "public"."notification_kind" ADD VALUE 'suggested';--> statement-breakpoint
ALTER TYPE "public"."notification_kind" ADD VALUE 'suggestion_decided';--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "suggestion_id" uuid;