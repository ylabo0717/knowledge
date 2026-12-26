ALTER TABLE "feed_items" ADD COLUMN "shared" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- 前からある項目は、ほかの人に見せた版のものを、公開ノートの項目とする。
-- 見せたかを残していない 0032 より前の公開（公開中の版を除く）は分からないので、持ち主だけに見せる
UPDATE "feed_items" SET "shared" = true FROM "note_revisions" WHERE "note_revisions"."id" = "feed_items"."revision_id" AND "note_revisions"."shared_chars_added" IS NOT NULL;--> statement-breakpoint
-- まだ配っていない公開のイベントも、同じ決まりで補う（ないと、配ったときに持ち主だけの項目になる）
UPDATE "outbox_events" SET "payload" = "payload" || jsonb_build_object('shared', "note_revisions"."shared_chars_added" IS NOT NULL) FROM "note_revisions" WHERE "outbox_events"."type" = 'note.published' AND "outbox_events"."dispatched_at" IS NULL AND "note_revisions"."id" = ("outbox_events"."payload"->>'revisionId')::uuid;
