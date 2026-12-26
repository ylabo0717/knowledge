ALTER TABLE "site_settings" ADD COLUMN "upload_quota_gib" smallint;--> statement-breakpoint
CREATE INDEX "attachments_uploader_size" ON "attachments" USING btree ("uploader_id","size");