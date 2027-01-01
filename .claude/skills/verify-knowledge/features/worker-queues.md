# ジョブ処理のキューと定期実行

ジョブ処理（`apps/worker`）は起動時に pg-boss のキューを作り、編集セッションの区切り（1 分ごと）、意味検索の埋め込みの作成（ノートと添付ファイルのそれぞれ 1 分ごと。[semantic-index.md](./semantic-index.md)）、ログインの記録の掃除（毎時 0 分）、ゴミ箱のノートを完全に消す（毎時 0 分）、閲覧の集計（10 分ごと）、通知のメールの送信（1 分ごと）、週次のお知らせの送信（日本時間の月曜 9 時から 24 時まで 1 分ごと。[notifications.md](./notifications.md) の `notifications-weekly`）、添付ファイルの中身の読み取り（1 分ごと）、Word・PowerPoint の変換（1 分ごと）、ストレージの使わない実体の回収（10 分ごと）、使った日の集計（10 分ごと。[usage.md](./usage.md) の `usage-rollup`）、使われない添付の削除（毎時 0 分。[attachments.md](./attachments.md)）、配り終えて 30 日たった `outbox_events` と、送り終えて 30 日たった新着メールの `notifications`（`kind` が `published`）の削除（毎時 0 分）、保存期間を過ぎた利用の記録の削除（毎時 0 分。[usage.md](./usage.md) の `usage-purge`）を定期実行に登録する。アウトボックスのイベントの配信はキューを使わず、起動してから 1 秒おきに繰り返す（失敗したら 1 分空ける）。Webhook の配信も、それとは別に 1 秒おきに繰り返す（[webhooks.md](./webhooks.md)）。リンク先のページの読み取りも同じように繰り返す（[link-cards.md](./link-cards.md)）。区切りは止まってから 10 分か、始まってから 60 分経った人の編集セッションを、その時点の本文で人の版にして閉じる。配信はまだ配っていない `outbox_events` を記録した順に受け取る側（検索の索引とフィード。[search.md](./search.md)、[feed.md](./feed.md)）へ渡し、`dispatched_at` を書く。掃除は期限切れのセッションと窓の終わった試行の回数を消す（[auth.md](./auth.md)）。完全に消すジョブは、ゴミ箱に移してから 30 日経ったノートを消す（[visibility-trash.md](./visibility-trash.md)）。集計は日本時間の昨日と今日の閲覧の記録を `note_daily_stats` に数え直す（[insights.md](./insights.md)）。回収は `storage_cleanups` の期限の来た予約の実体をストレージから消す（[attachments.md](./attachments.md) の `attachments-cleanup`）。

## Sub-features

- `worker-queues`: 16 のキュー（`revisions.close-idle-sessions`、`search.embed-notes`、`search.embed-attachments`、`auth.purge-expired`、`notes.purge-trash`、`insights.rollup`、`notifications.send`、`notifications.send-weekly`、`attachments.read-contents`、`attachments.convert-office`、`attachments.shrink-images`、`attachments.delete-unused`、`storage.cleanup`、`usage.rollup`、`usage.purge`、`outbox.purge`）ができる。`search.embed-notes`・`search.embed-attachments`・`attachments.read-contents`・`attachments.convert-office`・`attachments.shrink-images`・`notifications.send`・`notifications.send-weekly` は `policy` が `exclusive`（待っているか動いているジョブを 1 つに限る）で `retry_limit` が 0、`heartbeat_seconds` が 30、ほかは `standard` と 2 と空。前の版が違う設定で作ったキューは、起動したときに作り直す。
- `worker-stops`: SIGTERM を受けると、新しいジョブを始めず、動いているジョブのいまの 1 件（メール 1 通、変換 1 件など）を終えてから自分で終わる（待つのは 60 秒まで）。埋め込みは、長いノートやファイルの途中でもやめ、失敗に数えない。強制終了されたときも、起動し直してから 1 分ほどで残りを続ける。強制終了のときに埋め込んでいた 1 件だけは、失敗 1 回（`INTERRUPTED`）と数え、さらに 1〜2 分あとに試し直す。
- `worker-logs-failures`: ジョブが失敗すると、`ジョブ <キューの名前> が失敗した` と原因のエラーがログに出る。DB が止まっている間の `pg-boss のエラー` は、初めの 1 回だけすぐ出て、続きは 1 分ごとに `pg-boss の同じエラーが、1 分の間にあと N 回あった` の 1 行になる。
- `worker-schedules`: `revisions.close-idle-sessions`・`search.embed-notes`・`search.embed-attachments`・`notifications.send`・`attachments.read-contents`・`attachments.convert-office`・`attachments.shrink-images` が `* * * * *`（UTC）、`auth.purge-expired`・`notes.purge-trash`・`attachments.delete-unused`・`outbox.purge`・`usage.purge` が `0 * * * *`（UTC）、`insights.rollup`・`storage.cleanup`・`usage.rollup` が `*/10 * * * *`（UTC）、`notifications.send-weekly` が `* 9-23 * * 1`（Asia/Tokyo）で登録される。
- `worker-runs-job`: 定期実行の時刻が来ると、`revisions.close-idle-sessions` のジョブが取り出されて処理され、止まってから 10 分経ったセッションは `idle`、始まってから 60 分経ったセッションは `max_duration` の人の版ができる。まだ区切らないセッションは開いたまま。
- `worker-delivers-events`: 1 秒おきの配信が、`dispatched_at` が空の `outbox_events` をすべて受け取る側へ渡して `dispatched_at` を埋める。`note.published` を受けると、そのノートの公開中の版で `search_documents` の行を書き換え（ゴミ箱にあれば消す）、`payload` の `feed` が `new` か `update` なら `feed_items` に 1 行足す（同じ版はもう 1 度受けても増えない）。`note.visibility_changed`・`note.trashed`・`note.restored` を受けると、ノートのいまの状態で `search_documents` の行を作り直す（ゴミ箱にあれば消し、公開範囲を書き換える）。`note.visibility_changed` の `payload` に `feed` があれば、`feed_items` に 1 行足す（同じ版の行があれば書き換える）。`note.status_changed`（「情報が古い」を切り替えたとき）も `search_documents` の行を作り直すだけ。`note.owner_changed`（管理者がノートを引き継いだとき）も `search_documents` の行を作り直し、`note_views` の `owner_id` をいまの持ち主に直す。`note.revision_created` は受け取るだけで、索引もフィードも変えない。`note.published`・`note.visibility_changed`・`note.trashed`・`note.restored`・`note.purged` では、ノートを `search_embedding_pending` に予約する（埋め込みは `search.embed-notes` が作る）。
- `worker-delivery-retry`: 受け取る側が失敗したイベントは飛ばし、ほかのイベントは同じ回に配る。失敗したイベントの `attempts` が増え、`next_attempt_at`（1・2・4・8・16・32・60・60・60 分後）と `last_error`（エラーの名前と DB のコードだけ。本文は出ない）が入る。待っている間は、同じ `order_key`（ノートの状態のイベントなら `note:<id>`）の後ろのイベントも配らない。10 回目の失敗で `quarantined_at` が入り、自動では配らない（ログに「隔離した」）。同じノートの後ろのイベントは進む。状態の確認と再実行は [admin.md](./admin.md) の `admin-deliveries`。

## How to get to it (user POV)

- 利用者は直接触らない。人が画面で書いて手を止めると、10 分後に版ができる（画面のログインはまだない）。
- 運用する人がジョブ処理を起動し、DB の `pgboss` スキーマとログで動きを見る。

## Driving it with verify.sh

Preconditions:

- `$V doctor` がすべて `ok`（「ジョブ処理が定期実行を登録している」を含む）。

- **キュー。** `$V sql "select name, policy, retry_limit, heartbeat_seconds from pgboss.queue where name not like '\_\_pgboss%' order by name"`。上の 16 が出る。
- **定期実行。** `$V sql "select name, cron, timezone from pgboss.schedule order by name"`。`attachments.convert-office | * * * * * | UTC`、`attachments.delete-unused | 0 * * * * | UTC`、`attachments.read-contents | * * * * * | UTC`、`attachments.shrink-images | * * * * * | UTC`、`auth.purge-expired | 0 * * * * | UTC`、`insights.rollup | */10 * * * * | UTC`、`notes.purge-trash | 0 * * * * | UTC`、`notifications.send | * * * * * | UTC`、`notifications.send-weekly | * 9-23 * * 1 | Asia/Tokyo`、`outbox.purge | 0 * * * * | UTC`、`revisions.close-idle-sessions | * * * * * | UTC`、`search.embed-attachments | * * * * * | UTC`、`search.embed-notes | * * * * * | UTC`、`storage.cleanup | */10 * * * * | UTC`、`usage.purge | 0 * * * * | UTC`、`usage.rollup | */10 * * * * | UTC` の 16 行。
- **起動の記録。** `grep '"logger":"worker"' .verify/run/worker.log`。`"message":"起動した"` の行がある。
- **ジョブが動く。** 起動から 2 分待ってから `$V sql "select name, state, count(*) from pgboss.job where name = 'revisions.close-idle-sessions' group by 1, 2"`。`completed` が 1 件以上。
- **セッションを用意する。** 画面のログインがまだないので、人の編集セッションは DB に直接書いて用意する。`W=$($V token alice notes:write)` でトークンを作り、題を `区切りの検証 idle`・`区切りの検証 long`・`区切りの検証 fresh` に変えて 3 回 `$V capture worker-close-create-<idle|long|fresh> -X POST -H "authorization: Bearer $W" -H 'content-type: application/json' -d '{"title":"区切りの検証 idle","markdown":"AI の本文"}' http://localhost:18787/api/v1/notes`（どれも 201 で、版 1 は AI の版）。`$V sql "select count(*) from note_changes"` と `$V sql "select count(*) from outbox_events"` を控えてから（どちらも 3）、止まってから 11 分（idle）、始まってから 61 分で止まってから 1 分（long）、始まってから 5 分で止まってから 1 分（fresh）のセッションにする。
  - `$V sql "update notes set body = body || E'\n人の行', session_editor_id = owner_id, session_started_at = now() - interval '20 minutes', last_edited_at = now() - interval '11 minutes' where title = '区切りの検証 idle'"`
  - `$V sql "update notes set body = body || E'\n人の行', session_editor_id = owner_id, session_started_at = now() - interval '61 minutes', last_edited_at = now() - interval '1 minute' where title = '区切りの検証 long'"`
  - `$V sql "update notes set body = body || E'\n人の行', session_editor_id = owner_id, session_started_at = now() - interval '5 minutes', last_edited_at = now() - interval '1 minute' where title = '区切りの検証 fresh'"`
- **版ができる。** 2 分待ってから `$V sql "select n.title, r.number, r.trigger, r.author_type, r.token_id is null as no_token, r.body like '%人の行' as human_body from note_revisions r join notes n on n.id = r.note_id order by n.title, r.number"`。idle に版 2（`idle`・`human`・トークンなし・「人の行」を含む）、long に版 2（`max_duration`、ほかは同じ）、fresh は版 1（`agent`）だけ。
- **セッションが閉じ、本文とバージョン番号はそのまま。** `$V sql "select title, version, session_started_at, last_edited_at, body from notes order by title"`。idle と long は 2 列とも空で、`version` は 0 のまま、本文は「人の行」を含んだまま。fresh はセッションが開いたまま。
- **副作用。** `outbox_events` が 2 行増え、増えた行は `note.revision_created` で、`noteId` が idle と long のノート。フィードの判定は公開のときなので、`note_revisions.feed_worthy` は `false` のまま。`note_changes` は増えない。`grep '件の編集セッションを版にした' .verify/run/worker.log` に `"closed":2` の行が 1 つ（2 つが別の分に分かれたら `"closed":1` が 2 つ）。
- **二度は区切らない。** もう 2 分待って、上の版の一覧が変わらない。
- **イベントを配る。** 上の 5 つのイベント（作成の 3 つと区切りの 2 つ）は、数秒ほどで配られる。`$V sql "select type, payload->>'noteId' as note, dispatched_at is not null as dispatched from outbox_events order by created_at"` がすべて `t`。`$V sql "select n.title, d.revision, d.body like '%人の行' as human_body from search_documents d join notes n on n.id = d.note_id order by n.title"` は 0 行（どれも公開していないので、区切っても索引は変わらない）。3 つを `POST /notes/<id>/publish` で公開して数秒待つと 3 行になり、idle と long は版 2 で「人の行」を含む。fresh はセッションを `publish` の版 2 にして公開するので、これも「人の行」を含む。`grep '件のイベントを配った' .verify/run/worker.log` に `"delivered"` の行。
- **配り直しても同じ。** `$V sql "update outbox_events set dispatched_at = null"` で配信済みを消して数秒待つと、`dispatched_at` がまた埋まり、`search_documents` の行は上と同じ（`"delivered":8` の行が増える。公開で `note.published` 3 つと fresh の `note.revision_created` 1 つが足される）。
- **失敗するイベントを飛ばす。** 受け取る側が必ず失敗するイベントを直接書く。`$V sql "insert into outbox_events (id, type, payload, order_key) values (gen_random_uuid(), 'note.trashed', '{\"noteId\":\"not-a-uuid\"}', 'note:not-a-uuid')"` の直後にふつうのノートを公開する。数秒待つと、公開のイベントは `dispatched_at` が埋まり、`$V sql "select type, attempts, next_attempt_at, last_error, quarantined_at from outbox_events where dispatched_at is null"` に失敗した 1 行（`attempts` 1）。`grep 'を配れなかった' .verify/run/worker.log`。`$V sql "update outbox_events set attempts = 9, next_attempt_at = null where order_key = 'note:not-a-uuid'"` で次の失敗を 10 回目にすると、数秒で隔離される。
- **止める。** `kill -TERM <ジョブ処理の node のプロセス>`。待っているだけなら 1 秒以内に、ログに「SIGTERM を受けたので…」と「止まった」を書いて終わる。ジョブの途中なら、いまの 1 件を記録してから終わる（埋め込みは途中でやめ、`in_progress` が false に戻る。通知を何件も作り、応答の遅い SMTP サーバーを使うと見やすい。送った数と `notifications` の `outcome` が `sent` の数が合う）。`docker stop` と同じ形で確かめるときは、`unshare -pf` でジョブ処理を PID 1 にして起動する。最初のプロセスだけは、SIGTERM を受け取らなければ止まらない。
- **ジョブの失敗。** 動かしている途中で DB の表の名前を変えるなど、1 件ごとの失敗として扱われない失敗を起こすと、`grep 'が失敗した' .verify/run/worker.log` にキューの名前と `error` が出る。
- **後片付け。** `$V down` してから `$V up` し直す（`DELETE /notes/{id}` はゴミ箱に移すだけで、行は 30 日残る）。

## Gotchas

- 配信は同時に 1 つだけ（アドバイザリーロック）。配信の途中にほかのジョブ処理のプロセスが配ろうとしても、何も配らずに終わる（ログにも出ない）。

- pg-boss の定期実行は、分の境目をまたいでから次の確認周期で投入されるので、起動直後には `pgboss.job` が空のことがある。2 分は待つ。
- `pgboss.queue` には pg-boss 自身の `__pgboss__send-it` も入る。数で比べるときは除く。
- セッションは DB に直接書いて用意したもので、人の自動保存そのものを通したわけではない（画面のログインがまだないため）。人の自動保存から区切りまでは、中核とアダプターのテストで確かめている。
- 用意した fresh のセッションも、止まってから 10 分経てば区切られる。fresh が開いたままなのを確かめるのは、用意してから 9 分以内に済ませる。
- 用意の SQL はバージョン番号を上げず、`last_edited_by_type` も `agent` のまま。区切りのジョブもこの 2 つを変えないので、`version` が 0 のままなのは正しい。
- ジョブは時刻をジョブ処理のプロセスの時計で読み、用意の SQL は DB の `now()` を使う。同じ機械で動かすので、ずれは無視できる。
- 版の区切りの振る舞いを変えたら、別のスキル `verify-revision-sessions` の検査も走らせる。
