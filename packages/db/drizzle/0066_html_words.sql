-- 保存している本文とコメントの HTML から、画面の文言（日本語）を外す。文言は読むときに画面が入れる。
-- 置き換えるのは、変換が書いた決まった形だけ。どの形も " を含み、本文の < と属性の値の " は逃がしてあるので、書いた文章には当たらない。
-- 書いた人が「詳細」と題を付けた :::details は、保存した HTML では題のないものと見分けられないので、題のないものとして扱う（日本語の画面では同じ「詳細」と出る）
CREATE FUNCTION pg_temp.without_words(html text) RETURNS text LANGUAGE sql IMMUTABLE AS $$
	SELECT replace(regexp_replace(
		regexp_replace(
			regexp_replace(
				regexp_replace(
					regexp_replace(
						html,
						'(<button type="button" class="(?:code-copy|diagram-copy)"(?: data-copy="(?:image|source)")?>)[^<]*</button>', '\1</button>', 'g'),
					'(<a href="#[^"]*" class="heading-anchor") aria-label="「([^"]*)」へのリンク"', '\1 aria-label="\2"', 'g'),
				'<p class="mermaid-error" role="note">[^<（]*（(\d+) 行目）</p>', '<p class="mermaid-error" role="note" data-line="\1"></p>', 'g'),
			'<p class="mermaid-error" role="note">[^<]+</p>', '<p class="mermaid-error" role="note"></p>', 'g'),
		'<span class="katex-error" title="マクロを定義する命令[^"]*"', '<span class="katex-error math-macro"', 'g'),
		'<summary>詳細</summary><div class="details-content">', '<summary class="details-untitled"></summary><div class="details-content">')
$$;--> statement-breakpoint
UPDATE "note_revisions" SET "rendered_html" = pg_temp.without_words("rendered_html")
WHERE "rendered_html" ~ 'class="(code-copy|diagram-copy|heading-anchor|mermaid-error|katex-error)"|<summary>詳細</summary>';--> statement-breakpoint
UPDATE "comments" SET "html" = pg_temp.without_words("html")
WHERE "html" ~ 'class="(code-copy|diagram-copy|heading-anchor|mermaid-error|katex-error)"|<summary>詳細</summary>';--> statement-breakpoint
DROP FUNCTION pg_temp.without_words(text);
