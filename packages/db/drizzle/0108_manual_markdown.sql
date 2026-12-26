ALTER TABLE "manual_pages" ADD COLUMN "markdown" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "manual_pages" ADD COLUMN "search_text" text DEFAULT '' NOT NULL;