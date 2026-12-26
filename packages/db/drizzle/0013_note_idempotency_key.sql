ALTER TABLE "notes" ADD COLUMN "idempotency_key" text;--> statement-breakpoint
ALTER TABLE "notes" ADD COLUMN "idempotency_fingerprint" text;--> statement-breakpoint
CREATE UNIQUE INDEX "notes_idempotency_key" ON "notes" USING btree ("owner_id","idempotency_key");