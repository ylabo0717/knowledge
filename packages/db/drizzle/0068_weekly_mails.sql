CREATE TYPE "public"."weekly_mail_outcome" AS ENUM('sent', 'skipped', 'failed');--> statement-breakpoint
CREATE TABLE "weekly_mails" (
	"recipient_id" uuid PRIMARY KEY NOT NULL,
	"week" date NOT NULL,
	"outcome" "weekly_mail_outcome" NOT NULL,
	"recorded_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "mail_on_weekly" boolean DEFAULT true NOT NULL;