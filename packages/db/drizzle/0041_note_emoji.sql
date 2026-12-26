-- ノートに絵文字（絵文字 1 文字）を足す。付けていないノートは null で、画面は既定の絵文字を出す
ALTER TABLE "note_revisions" ADD COLUMN "emoji" text;--> statement-breakpoint
ALTER TABLE "notes" ADD COLUMN "emoji" text;