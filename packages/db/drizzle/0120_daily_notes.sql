ALTER TABLE "notes" ADD COLUMN "daily_date" date;--> statement-breakpoint
ALTER TABLE "notes" ADD COLUMN "created_as_daily_note" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "notes_daily_date" ON "notes" USING btree ("owner_id","daily_date") WHERE "notes"."daily_date" is not null;