ALTER TABLE "site_settings" ADD COLUMN "time_zone" text DEFAULT 'Asia/Tokyo' NOT NULL;--> statement-breakpoint
-- お知らせの終了日時の上限を、日本時間の年末から、いちばん東の時間帯の年末へ早めた。前の上限で保存した値が残ると、読むたびに契約の検査で落ちる
UPDATE "setting_groups" SET "value" = jsonb_set("value", '{expiresAt}', '"9999-12-31T09:59:00.000Z"')
WHERE "name" = 'announcement' AND ("value"->>'expiresAt')::timestamptz >= '9999-12-31T10:00:00Z';
