ALTER TABLE "comments" ADD COLUMN "quote_exact" text;--> statement-breakpoint
ALTER TABLE "comments" ADD COLUMN "quote_prefix" text;--> statement-breakpoint
ALTER TABLE "comments" ADD COLUMN "quote_suffix" text;--> statement-breakpoint
ALTER TABLE "comments" ADD COLUMN "quote_revision" integer;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_quote_whole" CHECK (num_nulls("comments"."quote_exact", "comments"."quote_prefix", "comments"."quote_suffix", "comments"."quote_revision") in (0, 4));--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_quote_on_live_thread" CHECK ("comments"."quote_exact" is null or ("comments"."parent_id" is null and "comments"."deleted_at" is null));