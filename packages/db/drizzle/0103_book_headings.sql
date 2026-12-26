CREATE TABLE "book_headings" (
	"book_id" uuid NOT NULL,
	"position" smallint NOT NULL,
	"title" text NOT NULL,
	CONSTRAINT "book_headings_book_id_position_pk" PRIMARY KEY("book_id","position")
);
--> statement-breakpoint
ALTER TABLE "book_headings" ADD CONSTRAINT "book_headings_book_id_books_id_fk" FOREIGN KEY ("book_id") REFERENCES "public"."books"("id") ON DELETE cascade ON UPDATE no action;