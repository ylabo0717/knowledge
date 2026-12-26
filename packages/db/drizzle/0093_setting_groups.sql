ALTER TYPE "public"."audit_action" ADD VALUE 'settings.login_changed' BEFORE 'webhook.created';--> statement-breakpoint
CREATE TABLE "setting_groups" (
	"name" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
