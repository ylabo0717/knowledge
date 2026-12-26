CREATE TYPE "public"."book_visibility" AS ENUM('public', 'private');--> statement-breakpoint
CREATE TABLE "book_notes" (
	"book_id" uuid NOT NULL,
	"note_id" uuid NOT NULL,
	"position" smallint NOT NULL,
	CONSTRAINT "book_notes_book_id_note_id_pk" PRIMARY KEY("book_id","note_id")
);
--> statement-breakpoint
CREATE TABLE "books" (
	"id" uuid PRIMARY KEY NOT NULL,
	"owner_id" uuid NOT NULL,
	"title" text NOT NULL,
	"emoji" text,
	"description" text NOT NULL,
	"visibility" "book_visibility" NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"idempotency_key" text,
	"idempotency_fingerprint" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "book_notes" ADD CONSTRAINT "book_notes_book_id_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."books"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "books" ADD CONSTRAINT "books_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "books_updated" ON "books" USING btree ("updated_at","id");--> statement-breakpoint
CREATE UNIQUE INDEX "books_idempotency_key" ON "books" USING btree ("owner_id","idempotency_key");