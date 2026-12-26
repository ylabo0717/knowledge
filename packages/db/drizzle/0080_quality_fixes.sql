ALTER TABLE "attachments" ADD COLUMN "content_postponed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "attachments" ADD COLUMN "preview_postponed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "attachments" ADD COLUMN "content_failures" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "attachments" ADD COLUMN "preview_failures" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "notes" ADD COLUMN "first_shared_at" timestamp with time zone;--> statement-breakpoint
-- 前にほかの人に見せたノートに、初めて見せた日時を入れる。入れないと、公開した人の数から消え、公開し直したときに初めて見せたと数える。
-- 見せたノートは、いま公開ノートとして公開しているか、見せた版（shared_chars_added）のあるもの。いつ見せたかの記録はないので、
-- いままでの数え方と同じく、公開の記録のうち最初のものにする（記録がなければ、最後に公開した日時）
UPDATE "notes" SET "first_shared_at" = coalesce("first"."at", "notes"."published_at")
FROM "notes" AS "shared" LEFT JOIN (
	SELECT "note_id", min("at") AS "at" FROM "note_changes" WHERE "kind" = 'publish' GROUP BY "note_id"
) AS "first" ON "first"."note_id" = "shared"."id"
WHERE "shared"."id" = "notes"."id" AND "notes"."published_revision_id" IS NOT NULL
	AND ("notes"."visibility" = 'public' OR EXISTS (
		SELECT 1 FROM "note_revisions" WHERE "note_revisions"."note_id" = "notes"."id" AND "note_revisions"."shared_chars_added" IS NOT NULL
	));--> statement-breakpoint
-- ここから下で使う関数。マイグレーションの接続を閉じると消える
CREATE FUNCTION pg_temp.with_lf(t text) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT regexp_replace(t, '\r\n?', E'\n', 'g') $$;--> statement-breakpoint
-- 検索の索引に入れる本文の形（改行は LF、濁点を分けて書いた文字は 1 文字にまとめた NFC）
CREATE FUNCTION pg_temp.indexed_body(t text) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT normalize(pg_temp.with_lf(t), NFC) $$;--> statement-breakpoint
-- 本文を書き換えたあとの、見出しの位置（UTF-16 の添字）。body は書き換える前の本文。見出しは出現順で行の頭から始まるので、見出しの間ごとに
-- 書き換えた長さを足していく（中核の composedNote と同じ。見出しのない版は null のまま）。UTF-16 の添字で切れるよう、1 文字で 2 つ分の文字（U+10000 から）を 2 つ並べてから切る
CREATE FUNCTION pg_temp.moved_headings(body text, headings jsonb, nfc boolean) RETURNS jsonb LANGUAGE plpgsql IMMUTABLE STRICT AS $$
DECLARE
	units text := regexp_replace(body, '([\U00010000-\U0010FFFF])', '\1\1', 'g');
	heading jsonb;
	piece text;
	start integer := 0;
	moved integer := 0;
	result jsonb := '[]';
BEGIN
	FOR heading IN SELECT value FROM jsonb_array_elements(headings) WITH ORDINALITY ORDER BY ordinality LOOP
		piece := substr(units, start + 1, greatest((heading->>'offset')::integer - start, 0));
		piece := regexp_replace(piece, '([\U00010000-\U0010FFFF])\1', '\1', 'g');
		piece := CASE WHEN nfc THEN pg_temp.indexed_body(piece) ELSE pg_temp.with_lf(piece) END;
		moved := moved + char_length(regexp_replace(piece, '([\U00010000-\U0010FFFF])', '\1\1', 'g'));
		start := (heading->>'offset')::integer;
		result := result || jsonb_build_array(heading || jsonb_build_object('offset', moved));
	END LOOP;
	RETURN result;
END
$$;--> statement-breakpoint
-- API が保存する前に改行を LF にそろえるようになったので、保存済みの本文もそろえる。CRLF のままだと、画面で 1 文字直しただけで全部の行が変わる。
-- 変換した HTML は書き換えない。ブラウザーは HTML の改行を LF として読むので、画面の文字も、その文字から選んだコメントの引用も変わらない
UPDATE "notes" SET "body" = pg_temp.with_lf("body") WHERE strpos("body", E'\r') > 0;--> statement-breakpoint
UPDATE "note_revisions" SET "body" = pg_temp.with_lf("body"), "headings" = pg_temp.moved_headings("body", "headings", false)
WHERE strpos("body", E'\r') > 0;--> statement-breakpoint
UPDATE "comments" SET "body" = pg_temp.with_lf("body") WHERE strpos("body", E'\r') > 0;--> statement-breakpoint
-- 検索の索引も、いまの API が入れる形にそろえる。そろえないと、濁点を分けて書いた前からのノートと添付ファイルが、見た目どおりの語で見つからない。
-- 意味検索の節は索引の本文での位置を持つので、本文の変わるノートの分を消し、消したノートだけ作り直しを予約する
WITH "stale" AS (
	DELETE FROM "search_embedding_chunks" WHERE "note_id" IN (
		SELECT "note_id" FROM "search_documents" WHERE "title" IS NOT NFC NORMALIZED OR "body" IS NOT NFC NORMALIZED OR strpos("body", E'\r') > 0
	) RETURNING "note_id"
)
INSERT INTO "search_embedding_pending" ("note_id") SELECT DISTINCT "note_id" FROM "stale"
ON CONFLICT ("note_id") DO UPDATE SET "ticket" = nextval(pg_get_serial_sequence('search_embedding_pending', 'ticket')),
	"attempts" = 0, "next_attempt_at" = NULL, "last_error" = NULL, "quarantined_at" = NULL;--> statement-breakpoint
UPDATE "search_documents" SET "title" = normalize("title", NFC), "body" = pg_temp.indexed_body("body"),
	"headings" = pg_temp.moved_headings("body", "headings", true)
WHERE "title" IS NOT NFC NORMALIZED OR "body" IS NOT NFC NORMALIZED OR strpos("body", E'\r') > 0;--> statement-breakpoint
-- 添付ファイルの埋め込みは、記録のないものをジョブ処理が作り直す（節は一緒に消える）
DELETE FROM "search_attachment_embeddings" WHERE "attachment_id" IN (
	SELECT "attachment_id" FROM "search_attachments" WHERE "text" IS NOT NFC NORMALIZED
);--> statement-breakpoint
UPDATE "search_attachments" SET "text" = normalize("text", NFC) WHERE "text" IS NOT NFC NORMALIZED;--> statement-breakpoint
-- 検索の言い換えの辞書も、API が受け取る形（NFC）にそろえる。そろえないと、画面が見せた設定と保存済みの設定がいつまでも食い違い、
-- 全体設定を二度と保存できない
UPDATE "site_settings" SET "search_paraphrases" = normalize("search_paraphrases"::text, NFC)::jsonb
WHERE "search_paraphrases"::text IS NOT NFC NORMALIZED;--> statement-breakpoint
-- 利用の記録の探した言葉も同じ。そろえないと、利用状況の「言い換えに足す」で、辞書にある言葉を、ないものとして重ねて足す
UPDATE "usage_events" SET "detail" = jsonb_set("detail", '{q}', to_jsonb(normalize("detail"->>'q', NFC)))
WHERE "kind" = 'search' AND "detail"->>'q' IS NOT NFC NORMALIZED;
