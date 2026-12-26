ALTER TABLE "comments" DROP CONSTRAINT "comments_deleted_body_empty";--> statement-breakpoint
ALTER TABLE "comments" ADD COLUMN "html" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_deleted_body_empty" CHECK ("comments"."deleted_at" is null or ("comments"."body" = '' and "comments"."html" = ''));