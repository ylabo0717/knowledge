CREATE TYPE "public"."locale" AS ENUM('ja', 'en');--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "locale" "locale";