-- ノートの「AI 生成の印」（書いた人の申告）を、下書きと版に足す
ALTER TABLE "note_revisions" ADD COLUMN "ai_generated" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "notes" ADD COLUMN "ai_generated" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- AI が作ったノートは、いままでどおり印を付けて見せる。下書きと公開中の版が違わないよう、下書きとすべての版に付ける
UPDATE "notes" SET "ai_generated" = true WHERE "created_by_type" = 'agent';--> statement-breakpoint
UPDATE "note_revisions" SET "ai_generated" = true FROM "notes"
WHERE "notes"."id" = "note_revisions"."note_id" AND "notes"."created_by_type" = 'agent';
