CREATE TABLE "attachment_previews" (
	"attachment_id" uuid PRIMARY KEY NOT NULL,
	"converted_at" timestamp with time zone NOT NULL,
	"pdf_storage_key" text,
	"page_count" integer,
	"cover_storage_key" text,
	"cover_width" integer,
	"cover_height" integer,
	CONSTRAINT "attachment_previews_converted" CHECK (num_nulls("attachment_previews"."pdf_storage_key", "attachment_previews"."page_count", "attachment_previews"."cover_storage_key", "attachment_previews"."cover_width", "attachment_previews"."cover_height") in (0, 5))
);
--> statement-breakpoint
ALTER TABLE "attachment_previews" ADD CONSTRAINT "attachment_previews_attachment_id_attachments_id_fk" FOREIGN KEY ("attachment_id") REFERENCES "public"."attachments"("id") ON DELETE no action ON UPDATE no action;