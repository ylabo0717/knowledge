DROP INDEX "note_daily_stats_owner_day";--> statement-breakpoint
CREATE INDEX "note_views_owner_day" ON "note_views" USING btree ("owner_id","day");