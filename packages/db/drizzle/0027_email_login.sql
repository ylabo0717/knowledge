CREATE TABLE "login_codes" (
	"email" text PRIMARY KEY NOT NULL,
	"challenge_hash" text NOT NULL,
	"code_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "login_codes_challenge_hash_unique" UNIQUE("challenge_hash")
);
--> statement-breakpoint
ALTER TABLE "users" DROP CONSTRAINT "users_upn_unique";--> statement-breakpoint
-- LDAP で作ったユーザーは、メールがなければ UPN をアドレスにする（ログインのアドレスと同じく小文字にまとめる）
UPDATE "users" SET "email" = lower(coalesce("email", "upn"));--> statement-breakpoint
ALTER TABLE "users" ALTER COLUMN "email" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "users" DROP COLUMN "upn";--> statement-breakpoint
ALTER TABLE "users" DROP COLUMN "department";--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_email_unique" UNIQUE("email");