CREATE TABLE "search_attachment_chunks" (
	"attachment_id" uuid NOT NULL,
	"generation" text NOT NULL,
	"idx" integer NOT NULL,
	"text" text NOT NULL,
	"embedding" vector(512) NOT NULL,
	CONSTRAINT "search_attachment_chunks_attachment_id_generation_idx_pk" PRIMARY KEY("attachment_id","generation","idx")
);
--> statement-breakpoint
CREATE TABLE "search_attachment_embeddings" (
	"attachment_id" uuid NOT NULL,
	"generation" text NOT NULL,
	"embedded_at" timestamp with time zone,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone,
	"last_error" text,
	CONSTRAINT "search_attachment_embeddings_attachment_id_generation_pk" PRIMARY KEY("attachment_id","generation")
);
--> statement-breakpoint
ALTER TABLE "search_attachment_chunks" ADD CONSTRAINT "search_attachment_chunks_embedding_fk" FOREIGN KEY ("attachment_id","generation") REFERENCES "public"."search_attachment_embeddings"("attachment_id","generation") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "search_attachment_embeddings" ADD CONSTRAINT "search_attachment_embeddings_attachment_fk" FOREIGN KEY ("attachment_id") REFERENCES "public"."search_attachments"("attachment_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "search_attachment_embeddings" ADD CONSTRAINT "search_attachment_embeddings_generation_fk" FOREIGN KEY ("generation") REFERENCES "public"."search_embedding_generations"("generation") ON DELETE cascade ON UPDATE no action;