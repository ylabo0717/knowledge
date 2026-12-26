CREATE TABLE "search_documents" (
	"note_id" uuid PRIMARY KEY NOT NULL,
	"owner_id" uuid NOT NULL,
	"visibility" "visibility" NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"tags" text[] NOT NULL,
	"revision" integer,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE INDEX "search_documents_title_bigm" ON "search_documents" USING gin (lower("title") gin_bigm_ops);--> statement-breakpoint
CREATE INDEX "search_documents_body_bigm" ON "search_documents" USING gin (lower("body") gin_bigm_ops);