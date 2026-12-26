ALTER TABLE "note_revisions" ALTER COLUMN "rendered_html" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "notes" DROP COLUMN "rendered_html";