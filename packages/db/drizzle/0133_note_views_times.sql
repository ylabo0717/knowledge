ALTER TABLE "note_daily_stats" ADD COLUMN "views" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "note_views" ADD COLUMN "times" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
-- これまでは同じ人の同じ日の閲覧を 1 回だけ記録していた。何度読んだかは分からないので、読んだ人の数を回数にする
UPDATE "note_daily_stats" SET "views" = "readers" WHERE "readers" > 0;
