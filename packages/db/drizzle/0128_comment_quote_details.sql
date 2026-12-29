ALTER TABLE "comments" ADD COLUMN "quote_start" integer;--> statement-breakpoint
ALTER TABLE "comments" ADD COLUMN "quote_strikes" jsonb;--> statement-breakpoint
ALTER TABLE "comments" ADD CONSTRAINT "comments_quote_details" CHECK ("comments"."quote_exact" is not null or ("comments"."quote_start" is null and "comments"."quote_strikes" is null));