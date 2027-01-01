# 閲覧の記録

ほかの人の公開ノートを読んだことを、計測のモジュールが `note_views` に 1 行ずつ記録する。画面は読む画面のタブが前面にある時間が合わせて 5 秒になったら `POST /api/v1/notes/<id>/views` を 1 回送る（本文は空の JSON、成功は 204）。トークンでの `GET /notes/<id>` と MCP の `get_note` は、API が経路（`api` / `mcp`）と使ったトークンを付けて自動で記録する。行はノート・閲覧者・日（Asia/Tokyo の暦の日）・経路の組で 1 つで、画面で同じ日に読み返すと、行を増やさず `times`（回数）が 1 増える。本人の閲覧と、読めないノートは記録しない。記録の集計（マイページの数字）は [insights.md](./insights.md)。画面で読んだときは、これとは別に本人の既読（`note_reads`。人とノートの組で 1 行）も残し、トップの「未読」（[web-home.md](./web-home.md) の `web-home-unread`）から除くためだけに使う。

## Sub-features

- `views-post`: 画面のセッションで `POST /notes/<id>/views`（`content-type: application/json`、本文 `{}`）は 204 で本文なし。`note_views` に `channel = web`、`token_id` が空の行が 1 つ。同じ日にもう一度送っても 204 で行は増えず、その行の `times` が 1 から 2 になる。
- `views-post-own`: 自分のノートは 204 で、行は増えない。
- `views-post-not-found`: 読めないノート（他人の非公開ノート、ないノート）は 404 `NOT_FOUND`。
- `views-post-auth`: トークンは 403 `FORBIDDEN`（「この操作は API トークンではできません。画面にログインして行ってください。」）。認証なしは 401。本文も Content-Type もない POST は CSRF の確かめで 403。
- `views-get-token`: トークンでの `GET /notes/<id>` は `channel = api` と、そのトークンの `token_id` で 1 行。同じ日に何度取得しても 1 行。持ち主のトークンと、画面のセッションでの取得は記録しない。見出しが見つからない（404 `HEADING_NOT_FOUND`）ときも記録しない。
- `views-link-previews`: 内部リンクの下見（`GET /notes/link-previews`）はトークンでも画面のセッションでも記録しない。読む画面で「概要」を開いて 5 秒以上待っても、リンク先の行は増えない（[links.md](./links.md) の `web-link-preview`）。
- `views-read`: `POST /notes/<id>/views` は、ほかの人のノートなら `note_reads` に 1 行（`user_id`・`note_id`）を残す。何度送っても 1 行のまま。「指定した人だけ」のノートを選ばれた人が読むと、`note_views` は増えず `note_reads` だけが増える。自分のノートとトークンでの取得では増えない。
- `views-unread`: `GET /notes?unread=only` は、`note_reads` にない、ほかの人のノートだけを `GET /notes` と同じ形・並びで返す（トークンでも同じ）。読んだノートは公開し直しても戻らない。`unread` のほかの値は 400。
- `views-mcp`: MCP の `get_note` は `channel = mcp` とトークンの `token_id` で 1 行（REST の `api` の行とは別）。
- `views-day`: `day` は日本時間の日。UTC ではまだ前の日でも、日本時間で日付が変われば別の行になる。
- `views-purge`: ゴミ箱から完全に消したノートの行は、完全削除のイベント（`note.purged`）を受けてジョブ処理の配信が消す（同じときに `note_daily_stats` と `note_reads` の行も消える。[insights.md](./insights.md)）。
- `web-views`: 読む画面を開いて 5 秒たつと、ブラウザーが `POST /api/v1/notes/<id>/views` を 1 回送り、204 が返る。持ち主には送らない。

## How to get to it (user POV)

- 画面の読む画面（`/notes/<id>`）を、ログインして 5 秒以上開いておく。
- Bearer トークンで `GET /api/v1/notes/<id>` を呼ぶか、MCP の `get_note` を呼ぶ。
- 画面のログインのセッションで `POST /api/v1/notes/<id>/views` を直接送る。

## Driving it with verify.sh

Preconditions:

- `$V doctor` がすべて `ok`。`$V sql "select count(*) from note_views"` が `0`。
- `W=$($V token alice notes:write)`、`B=$($V token bob notes:read)`。alice のトークンで公開ノートを作って公開する（[likes.md](./likes.md) の前提と同じ）。非公開のノートも 1 つ作って公開しておく。
- `SB=$($V login bob)`、`SA=$($V login alice)` でセッションの秘密の値を取る（[auth.md](./auth.md)）。

- **画面の閲覧。** `$V capture views-post -X POST -H "cookie: __Host-knowledge-session=$SB" -H 'content-type: application/json' -d '{}' http://localhost:18787/api/v1/notes/<id>/views`。204。`$V sql "select channel, token_id is null, day, times from note_views"` が `web | t | <日本時間の今日> | 1`。もう一度送っても 204 で 1 行のまま、`times` が 2 になる。
- **既読と未読。** 送る前と後で `curl -s -H "cookie: __Host-knowledge-session=$SB" 'http://localhost:18787/api/v1/notes?unread=only'` を比べると、送ったノートだけが消える。`$V sql "select count(*) from note_reads"` が 1 増える。
- **まとめて既読。** `SB` で `PUT /api/v1/me/read-batches/<UUID>` に `{"through":"<unread=only の先頭のノートの updatedAt>"}` を送ると `{"count":<未読の数>}`。同じ UUID で送り直しても同じ数。`GET /api/v1/me/unread-count` は 0 になり、`DELETE /api/v1/me/read-batches/<UUID>`（204）で元の数に戻る。間に画面の閲覧（`POST /notes/<id>/views`）を送ったノートは戻らない。どれもトークンでは 403 で、`note_views` は増えない。
- **自分のノート。** `SA` で同じ要求を送る。204 で、行は増えない。
- **読めない・送れない。** `SB` で非公開ノートに送ると 404。`-H "authorization: Bearer $B"` で送ると 403。認証なしは 401。`-d '{}'` と Content-Type を外すと 403（CSRF）。どれも行は増えない。
- **トークンでの取得。** `$V capture views-get-token -H "authorization: Bearer $B" 'http://localhost:18787/api/v1/notes/<id>?format=none'` を 2 回。`channel = api` の行が 1 つで、`token_id` が bob のトークンの ID（`$V sql "select t.id from api_tokens t join users u on u.id = t.user_id where u.handle = 'bob'"`）。`SB` の Cookie での GET と、`W` での GET では行は増えない。
- **MCP。** [mcp.md](./mcp.md) の `tool` 関数で `tool views-mcp "$B" get_note '{"id":"<id>","format":"none"}'`。`channel = mcp` の行が 1 つ増える。
- **画面。** playwright で bob として `/login?next=%2Fnotes%2F<別の公開ノートの id>` からログインし、読む画面のまま 8 秒待つ。開いてから約 5 秒で `POST /api/v1/notes/<id>/views` が 1 回だけ出て 204。alice（持ち主）で同じだけ開いても、その要求は出ない。
- **完全削除。** [visibility-trash.md](./visibility-trash.md) の手順でノートを完全に消し、イベントの配信（1 秒おき）を待つと、そのノートの行がなくなる。

## Gotchas

- `day` は日本時間で決まるので、UTC の 15 時（日本時間の 0 時）をまたぐと、同じ人の同じノートの閲覧でも別の行になる。数を確かめるときは時刻を見る。
- 画面の 5 秒は、タブが前面にある時間だけを数える。playwright のヘッドレスのページは見えている扱い（`visibilityState` が `visible`）。
- 同じ人・同じ日・同じ経路の行は 1 つなので、画面の確かめに API で送ったのと同じノートを使うと、ブラウザーの送信は 204 でも行は増えない（`times` だけが増える）。別のノートを使う。
- `$V token bob` で作った bob と、`$V login bob` した bob はアドレス（`bob@example.com`）で同じユーザーになる。
