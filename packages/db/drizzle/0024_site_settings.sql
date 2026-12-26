ALTER TYPE "public"."audit_action" ADD VALUE 'settings.changed';--> statement-breakpoint
CREATE TABLE "site_settings" (
	"id" smallint PRIMARY KEY DEFAULT 1 NOT NULL,
	"default_editor_mode" "editor_mode" NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "site_settings_single_row" CHECK ("site_settings"."id" = 1)
);
--> statement-breakpoint
ALTER TABLE "audit_logs" ALTER COLUMN "target_id" DROP NOT NULL;