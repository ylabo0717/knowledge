-- ページは API の起動のたびに Git のファイルから入れ直すので、いまの行は消してよい
DELETE FROM "manual_pages";--> statement-breakpoint
ALTER TABLE "manual_pages" ADD COLUMN "markdown" text NOT NULL;