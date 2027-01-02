ALTER TABLE "attachments" ADD COLUMN "edit_source_id" uuid;--> statement-breakpoint
ALTER TABLE "attachments" ADD COLUMN "edit" jsonb;--> statement-breakpoint
CREATE INDEX "attachments_edit_source" ON "attachments" USING btree ("edit_source_id") WHERE "attachments"."edit_source_id" is not null;--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_edit" CHECK (("attachments"."edit_source_id" is null) = ("attachments"."edit" is null));