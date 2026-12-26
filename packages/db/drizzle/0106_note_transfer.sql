ALTER TYPE "public"."audit_action" ADD VALUE 'user.notes_transferred' BEFORE 'note.read_by_admin';--> statement-breakpoint
DROP INDEX "notes_idempotency_key";--> statement-breakpoint
ALTER TABLE "notes" ADD COLUMN "original_owner_id" uuid;--> statement-breakpoint
ALTER TABLE "notes" ADD CONSTRAINT "notes_original_owner_id_users_id_fk" FOREIGN KEY ("original_owner_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "notes_idempotency_key" ON "notes" USING btree ("owner_id","idempotency_key") WHERE "notes"."idempotency_key" is not null;--> statement-breakpoint
ALTER TABLE "note_daily_stats" DROP COLUMN "owner_id";