ALTER TABLE "comments" ADD COLUMN "idempotency_key" text;--> statement-breakpoint
ALTER TABLE "comments" ADD COLUMN "idempotency_fingerprint" text;--> statement-breakpoint
CREATE UNIQUE INDEX "comments_idempotency_key" ON "comments" USING btree ("author_id","idempotency_key");