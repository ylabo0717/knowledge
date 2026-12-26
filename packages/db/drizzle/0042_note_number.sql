-- ノートの通し番号。本文の #番号 はこれでノートを指すので、一度振った番号は変えない
ALTER TABLE "notes" ADD COLUMN "number" bigserial NOT NULL;--> statement-breakpoint
-- 前からあるノートは、表を読んだ順ではなく作った順（作った時刻、同じなら ID）に番号を振り直し、次の番号をその後ろから始める
UPDATE "notes" SET "number" = "ordered"."n" FROM (SELECT "id", row_number() OVER (ORDER BY "created_at", "id") AS "n" FROM "notes") AS "ordered" WHERE "notes"."id" = "ordered"."id";--> statement-breakpoint
SELECT setval(pg_get_serial_sequence('notes', 'number'), (SELECT coalesce(max("number"), 0) + 1 FROM "notes"), false);--> statement-breakpoint
CREATE UNIQUE INDEX "notes_number" ON "notes" USING btree ("number");
