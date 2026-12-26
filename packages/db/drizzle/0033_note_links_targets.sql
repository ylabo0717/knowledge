ALTER TABLE "note_links" DROP CONSTRAINT "note_links_source_note_id_title_pk";--> statement-breakpoint
-- リンクの行は、リンク元とリンク先の組を 1 行にする（題でも ID でも同じノートを指せば 1 行）。見つからなかったリンク（リンク先が空）は使わないので消し、
-- 同じリンク元から別の題で同じノートへ向かう行は 1 つを残す。題で探したリンク先は ID で残るので、公開し直さなくてもバックリンクは変わらない。
-- これより前に公開した本文の /notes/{ID} へのリンクは、ほかのリンクと同じく公開し直したときに数え始める
DELETE FROM "note_links" WHERE "target_note_id" IS NULL;--> statement-breakpoint
DELETE FROM "note_links" a USING "note_links" b
WHERE a."source_note_id" = b."source_note_id" AND a."target_note_id" = b."target_note_id" AND a."title" > b."title";--> statement-breakpoint
ALTER TABLE "note_links" ALTER COLUMN "target_note_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "note_links" ADD CONSTRAINT "note_links_source_note_id_target_note_id_pk" PRIMARY KEY("source_note_id","target_note_id");--> statement-breakpoint
ALTER TABLE "note_links" DROP COLUMN "title";
