-- 意味検索の索引。公開中の版の節と埋め込み、索引の世代、埋め込みを作る予約を検索のモジュールに持たせる。
-- いままでのノートは、ジョブ処理が初めて世代を作り始めるときに、全文検索の索引にあるノートをすべて予約して作るので、ここでは埋めない
CREATE TABLE "search_embedding_chunks" (
	"note_id" uuid NOT NULL,
	"generation" text NOT NULL,
	"idx" integer NOT NULL,
	"revision" integer NOT NULL,
	"anchor" text,
	"start" integer NOT NULL,
	"end" integer NOT NULL,
	"embedding" vector(512) NOT NULL,
	CONSTRAINT "search_embedding_chunks_note_id_generation_idx_pk" PRIMARY KEY("note_id","generation","idx")
);
--> statement-breakpoint
CREATE TABLE "search_embedding_generations" (
	"generation" text PRIMARY KEY NOT NULL,
	"model" text NOT NULL,
	"model_revision" text NOT NULL,
	"dimensions" integer NOT NULL,
	"input_format" integer NOT NULL,
	"chunking" integer NOT NULL,
	"built_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "search_embedding_pending" (
	"note_id" uuid PRIMARY KEY NOT NULL,
	"ticket" bigserial NOT NULL
);
--> statement-breakpoint
ALTER TABLE "search_embedding_chunks" ADD CONSTRAINT "search_embedding_chunks_generation_fk" FOREIGN KEY ("generation") REFERENCES "public"."search_embedding_generations"("generation") ON DELETE cascade ON UPDATE no action;