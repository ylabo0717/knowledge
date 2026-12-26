-- フィードを、公開した時刻の順から、フィードに届いた順（seq）に並べ替える。公開した時刻が前の項目があとから届いても先頭に出し、
-- 番号で覚えた境目（画面の「ここまで確認」）や続きの位置が取りこぼさないようにする
DROP INDEX "feed_items_newest";--> statement-breakpoint
ALTER TABLE "feed_items" ADD COLUMN "seq" bigserial NOT NULL;--> statement-breakpoint
-- 前からある項目は、いままでの並び（公開した時刻、同じなら版の ID）の順に番号を振り直し、次の番号をその後ろから始める
UPDATE "feed_items" SET "seq" = "ordered"."n" FROM (SELECT "revision_id", row_number() OVER (ORDER BY "at", "revision_id") AS "n" FROM "feed_items") AS "ordered" WHERE "feed_items"."revision_id" = "ordered"."revision_id";--> statement-breakpoint
SELECT setval(pg_get_serial_sequence('feed_items', 'seq'), (SELECT coalesce(max("seq"), 0) + 1 FROM "feed_items"), false);--> statement-breakpoint
CREATE UNIQUE INDEX "feed_items_seq" ON "feed_items" USING btree ("seq");
