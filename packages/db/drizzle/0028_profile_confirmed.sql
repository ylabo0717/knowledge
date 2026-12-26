ALTER TABLE "users" ADD COLUMN "profile_confirmed_at" timestamp with time zone;--> statement-breakpoint
-- いまいるユーザーは表示名を決めたことにする（初回の画面を出さない）
UPDATE "users" SET "profile_confirmed_at" = "created_at";
