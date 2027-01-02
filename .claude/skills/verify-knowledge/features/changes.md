# 変更の一覧（外部連携）

ほかのシステムがノートの写しを最新に保つための `GET /changes`。公開・公開範囲の変更・「この情報は古い」の切り替え・ゴミ箱への出し入れを起きた順に、呼んだ人から見たいまの状態で返す。行は `note_changes`。変更があったことを待たずに知る Webhook は [webhooks.md](./webhooks.md)。

## Sub-features

- `changes-upsert`: いま読める公開したノートの変更は `{"type":"upsert","noteId","at","note":{一覧と同じ形から likeCount と commentCount を除いたもの}}`。
- `changes-remove`: 非公開にした・ゴミ箱に移したノートの変更は `{"type":"remove","noteId","at"}`。読めないまま公開したノートの変更は出ない。
- `changes-last`: いま読めるノートは、最後の変更の 1 件だけ。非公開のまま何度か公開してから公開ノートにしても、ほかの人には 1 件しか出ない（読めなかったころの回数と日時が漏れない）。
- `changes-status`: 「この情報は古い」の切り替え（`PUT /notes/<id>/status`。行の `kind` は `status`）は、読める人には `note.status` が新しい値の `upsert`。同じ値を送り直しても行は増えない。ほかの人の非公開のノートとまだ公開していないノートの切り替えは、`remove` でも出ない（ID が漏れない）。
- `changes-cursor`: 応答の `cursor` を付けるとそのあとの変更だけ。変更がなければ同じ `cursor` と空の `changes`。`limit`（既定 100、最大 500）を超えると `hasMore: true`。壊れた `cursor` と、いちばん新しい変更より先の `cursor`（バックアップから戻したあと）は 400、認証なしは 401。

## Driving it with verify.sh

- `W=$($V token alice notes:write)`、`R=$($V token bob notes:read)`。alice でノートを作って公開する（features/notes.md）。
- `$V capture changes-first -H "authorization: Bearer $R" http://localhost:18787/api/v1/changes` で `upsert`。返った `cursor` を付けて読み直すと空。
- alice が `PUT /notes/<id>/visibility`（`private`）してから `?cursor=…` で読むと `remove`。その前に `PUT /notes/<id>/status`（`outdated`）を送れば `upsert`、非公開にしたあとに送れば bob には何も出ない。`$V sql "select seq, kind from note_changes order by seq"`。
