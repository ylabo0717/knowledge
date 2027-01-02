ALTER TABLE "user_active_days" ADD COLUMN "direct_visits" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "user_active_days" ADD COLUMN "mail_visits" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "user_active_days" ADD COLUMN "link_visits" integer DEFAULT 0 NOT NULL;