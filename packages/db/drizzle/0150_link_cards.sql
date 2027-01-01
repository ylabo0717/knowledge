CREATE TABLE "link_cards" (
	"url" text PRIMARY KEY NOT NULL,
	"title" text,
	"description" text,
	"image_id" uuid,
	"image_content_type" text,
	"image_width" integer,
	"image_height" integer,
	"read_at" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "note_link_cards" (
	"note_id" uuid NOT NULL,
	"url" text NOT NULL,
	CONSTRAINT "note_link_cards_note_id_url_pk" PRIMARY KEY("note_id","url")
);
--> statement-breakpoint
ALTER TABLE "note_link_cards" ADD CONSTRAINT "note_link_cards_url_link_cards_url_fk" FOREIGN KEY ("url") REFERENCES "public"."link_cards"("url") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "link_cards_due" ON "link_cards" USING btree ("next_attempt_at") WHERE "link_cards"."next_attempt_at" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "link_cards_image" ON "link_cards" USING btree ("image_id");--> statement-breakpoint
CREATE INDEX "note_link_cards_url" ON "note_link_cards" USING btree ("url");