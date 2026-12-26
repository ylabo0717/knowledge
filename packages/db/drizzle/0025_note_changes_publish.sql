-- 変更の一覧（GET /changes）で、公開の変更の種類を upsert から publish に改めた。前に書いた行も読めるようそろえる
UPDATE "note_changes" SET "kind" = 'publish' WHERE "kind" = 'upsert';
