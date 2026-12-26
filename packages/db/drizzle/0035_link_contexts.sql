-- バックリンクに添えるリンクのまわり（note_links.context）と、内部リンクの下見に出す抜粋（note_revisions.excerpt）は、公開するときに本文から作る。
-- これより前に公開したままのリンクと版は null のままにし、画面と API はまわり・抜粋なしで出す（公開し直したときから入る）
ALTER TABLE "note_links" ADD COLUMN "context" jsonb;--> statement-breakpoint
ALTER TABLE "note_revisions" ADD COLUMN "excerpt" text;
