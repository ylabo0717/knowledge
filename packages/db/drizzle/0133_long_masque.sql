ALTER TABLE "search_documents" ADD COLUMN "error_codes" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
-- 索引はイベントを受けて作り直すだけなので、すでに公開してあるノートのエラーコードは、索引の題と本文から写しておく。
-- 読む画面に出ないところのうち、HTML のコメントとリンクの行き先だけを除く。ほかの書き方（参照の定義など）のコードは残るが、
-- つながりの候補は本文を読んで理由を確かめるので、それだけのノートは返さない。ノートを公開し直すと、中核の errorCodeKeysIn で作り直す。
-- 識別子の境目は、中核の errorCodesIn（identifier.ts）と同じ
UPDATE "search_documents" SET "error_codes" = array(
	SELECT DISTINCT upper("code"[1])
	FROM regexp_matches("title" || E'\n' || regexp_replace(regexp_replace("body", '<!--.*?-->', E'\n', 'g'), '\]\([^()]*\)', E'\n', 'g'), '(?<![A-Za-z0-9_])(?<![A-Za-z0-9_][.#-])(ERR_[0-9]{1,64})(?![A-Za-z0-9_])(?![.#-][A-Za-z0-9_])', 'gi') AS "code"
) WHERE lower("title") LIKE '%err\_%' OR lower("body") LIKE '%err\_%';--> statement-breakpoint
ALTER TABLE "search_documents" ALTER COLUMN "error_codes" DROP DEFAULT;--> statement-breakpoint
CREATE INDEX "search_documents_error_codes" ON "search_documents" USING gin ("error_codes");
