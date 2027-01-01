-- 前から使っているカードは、いまのまま見せ続ける。まだ読めていなければ、読めたときから見せる
ALTER TABLE "note_link_cards" ADD COLUMN "added_at" timestamp with time zone;--> statement-breakpoint
UPDATE "note_link_cards" SET "added_at" = coalesce("link_cards"."read_at", now()) FROM "link_cards" WHERE "link_cards"."url" = "note_link_cards"."url";--> statement-breakpoint
ALTER TABLE "note_link_cards" ALTER COLUMN "added_at" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "site_settings" ADD COLUMN "link_cards" boolean DEFAULT true NOT NULL;