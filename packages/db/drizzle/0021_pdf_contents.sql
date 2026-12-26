CREATE TYPE "public"."attachment_variant_kind" AS ENUM('pdf_cover');--> statement-breakpoint
CREATE TABLE "attachment_variants" (
	"attachment_id" uuid NOT NULL,
	"kind" "attachment_variant_kind" NOT NULL,
	"storage_key" text NOT NULL,
	"content_type" text NOT NULL,
	"width" integer NOT NULL,
	"height" integer NOT NULL,
	CONSTRAINT "attachment_variants_attachment_id_kind_pk" PRIMARY KEY("attachment_id","kind")
);
--> statement-breakpoint
ALTER TABLE "attachments" ADD COLUMN "pdf_read_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "attachments" ADD COLUMN "page_count" integer;--> statement-breakpoint
ALTER TABLE "attachments" ADD COLUMN "extracted_text" text;--> statement-breakpoint
ALTER TABLE "attachment_variants" ADD CONSTRAINT "attachment_variants_attachment_id_attachments_id_fk" FOREIGN KEY ("attachment_id") REFERENCES "public"."attachments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "attachments_pending_pdfs" ON "attachments" USING btree ("created_at","id") WHERE "attachments"."content_type" = 'application/pdf' and "attachments"."pdf_read_at" is null;--> statement-breakpoint
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_pdf_read" CHECK ("attachments"."page_count" is null and "attachments"."extracted_text" is null or "attachments"."pdf_read_at" is not null and "attachments"."page_count" is not null and "attachments"."extracted_text" is not null);