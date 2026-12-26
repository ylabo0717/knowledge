CREATE TYPE "public"."manual_section" AS ENUM('start', 'read', 'write', 'admin');--> statement-breakpoint
CREATE TABLE "manual_pages" (
	"locale" "locale" NOT NULL,
	"slug" text NOT NULL,
	"section" "manual_section" NOT NULL,
	"position" smallint NOT NULL,
	"title" text NOT NULL,
	"html" text NOT NULL,
	CONSTRAINT "manual_pages_locale_slug_pk" PRIMARY KEY("locale","slug")
);
