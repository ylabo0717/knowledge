ALTER TABLE "note_revisions" ADD COLUMN "shared_chars_added" integer;--> statement-breakpoint
ALTER TABLE "note_revisions" ADD COLUMN "shared_chars_removed" integer;--> statement-breakpoint
ALTER TABLE "note_revisions" ADD CONSTRAINT "note_revisions_shared_chars" CHECK (("note_revisions"."shared_chars_added" is null) = ("note_revisions"."shared_chars_removed" is null));--> statement-breakpoint
-- ほかの人に見せた版を記録し始める前に公開した版のうち、ほかの人に見せたと確かめられるのは、公開ノートの公開中の版だけ
-- （それより前の版をどの範囲に公開したかは残っていない）。それを最初に見せた版とし、空の本文と比べた文字数（空白を除いた文字数。中核の countChars）を書く
-- 空白は中核と同じ JS の \s の文字を並べて指定する（PostgreSQL の \s は DB のロケールで決まり、NBSP や BOM を空白とみなさないことがある）
UPDATE "note_revisions" r SET "shared_chars_added" = char_length(regexp_replace(r."body", '[\t\n\v\f\r \u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]', '', 'g')), "shared_chars_removed" = 0
FROM "notes" n
WHERE n."published_revision_id" = r."id" AND n."visibility" = 'public';
