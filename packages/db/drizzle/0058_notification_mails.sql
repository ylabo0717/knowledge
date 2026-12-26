ALTER TYPE "public"."notification_outcome" ADD VALUE 'mail_off';--> statement-breakpoint
ALTER TYPE "public"."notification_outcome" ADD VALUE 'read';--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "mail_on_comment" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "mail_on_reply" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "mail_on_like" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "mail_on_link" boolean DEFAULT true NOT NULL;