ALTER TABLE "note_revisions" ADD COLUMN "tags" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "notes" ADD COLUMN "tags" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
-- タグを本文の #タグ からノートの項目に改めた。いま付いているタグ（公開中の版の本文から取ったもの）を、そのノートのすべての版と下書きのタグにする。
-- 古い版にも写すのは、マイグレーションより前の版を復元したときにタグが黙って消えないようにするため。
-- 新しい検証（1 つ 50 文字まで・1 ノート 10 個まで）を満たすものだけを名前の順に 10 個まで写す。前の抽出には上限がなく、そのまま写すと書く画面の保存が 400 になり続ける。
-- 長さは API（zod）と同じく UTF-16 の単位で数える（BMP の外の文字は 2 文字）
UPDATE "note_revisions" r SET "tags" = t."names"
FROM "notes" n, LATERAL (
	SELECT array_agg(k."name" ORDER BY k."name") AS "names"
	FROM (
		SELECT g."name"
		FROM "note_tags" nt JOIN "tags" g ON g."id" = nt."tag_id"
		WHERE nt."note_id" = n."id" AND char_length(g."name") + char_length(regexp_replace(g."name", '[^\U00010000-\U0010FFFF]', '', 'g')) <= 50 AND g."name" !~ '\s'
		ORDER BY g."name"
		LIMIT 10
	) k
) t
WHERE r."note_id" = n."id" AND t."names" IS NOT NULL;--> statement-breakpoint
UPDATE "notes" n SET "tags" = r."tags"
FROM "note_revisions" r
WHERE r."id" = n."published_revision_id";--> statement-breakpoint
-- 一覧と GET /tags の索引（note_tags）も、写さなかったタグを外して公開中の版のタグにそろえる
DELETE FROM "note_tags" nt
USING "tags" g, "notes" n
WHERE g."id" = nt."tag_id" AND n."id" = nt."note_id" AND NOT (g."name" = ANY(n."tags"));
