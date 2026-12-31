# いいね

読めるノートに、押すだけの軽い「いいね」を付けたり取り消したりする。ひとことは添えず、だれが押したかは見せない。`PUT /api/v1/notes/<id>/like` で付け、`DELETE` で取り消す。どちらも本文なしで送り、何度送っても同じ結果になり、応答はいいねの数と自分が付けているか（`{"count":…,"liked":…}`）。`GET /notes/<id>` も同じ形の `likes` と、付けられるか（`permissions.like`）を返す。自分のノートにも付けられる（自分のいいねは通知しない）。`permissions.like` が false になるのは、管理者として他人の非公開ノートを読むとき（`GET /admin/notes/<id>`）だけ。読めないノートは `GET /notes/<id>` と同じく 404。行は `likes`（ノートと人の組で 1 行）。画面では読む画面の本文の横（読み進めても見えたまま）と本文の下にボタンを出す。持ち主にもボタンを出し、隣の説明（書いた人に知らせる、など）は出さない。

## Sub-features

- `likes-put`: `PUT /notes/<id>/like` は 200 で `{"count":1,"liked":true}`。もう一度送っても同じで、`likes` は 1 行のまま。
- `likes-delete`: `DELETE /notes/<id>/like` は 200 で `{"count":0,"liked":false}`。付けていなくても同じ。
- `likes-get`: `GET /notes/<id>` に `likes`（数と、要求した人が付けているか）と `permissions.like`（持ち主も true）。
- `likes-own`: 自分のノートへの `PUT` で `{"count":<数+1>,"liked":true}`、`DELETE` で戻る。持ち主には通知のメールを送らない。
- `likes-not-found`: ないノート・他人の非公開ノート（管理者のセッションでも）・まだ公開していないノートは 404 `NOT_FOUND`。
- `likes-auth`: トークンなしは 401、`notes:read` だけのトークンは 403。`notes:write` で付けられる。
- `likes-csrf`: 本文も Content-Type もない `PUT`・`DELETE` は CSRF の確かめで止まらない。ログインのセッションでの、ほかのサイトからのフォーム送信の形の `POST` はこれまでどおり 403。
- `comment-likes`: `PUT` / `DELETE /comments/<コメントの id>/like` も同じ形で 200。返信・自分のコメント・コメントを受け付けないノートのコメントにも付けられる。`GET /notes/<id>/comments` と、投稿・編集の応答のコメントに `likes`。行は `comment_likes`（コメントと人の組で 1 行）。ない・削除した・読めないノートのコメントは 404 `COMMENT_NOT_FOUND`。
- `likes-list`: 一覧と同じ見出し（`GET /notes`・`/search`・`/feed`・`/me/follows/notes`・`/me/bookmarks`・`/notes/<id>/backlinks`・`/notes/link-previews`・`/me/insights`）に `likeCount`（自分のいいねも含むいまの数、なければ 0）。`GET /notes/<id>` は `likes` だけで、`GET /changes` の `note` も `likeCount` を持たない（いいねは変更にならない）。隣の `commentCount` は [comments.md](./comments.md) の `comments-list-count`。
- `web-list-likes`: 一覧のカード（トップ・検索・タグ・人・ブックマーク・バックリンク）の書いた人と日時の行に、公開したノートなら 0 でも ♡ と数（ARIA では `text: いいね <数>`）。まだ公開していない自分のノートのカードには出さない。
- `web-likes`: 読む画面の本文の下に `button "いいね <数>"`（`aria-pressed="false"`）。ボタンの隣に「書いた人に通知されます」。全文「参考になったら押してください。書いた人に通知され、数は全員に見えます（押した人の名前は表示されません）。」はボタンの `aria-describedby` と `title`。その下の行は自分用の `button "ブックマーク <題> #<番号>"` と「自分だけに見えます」（全文「自分用に保存します。書いた人には通知されず、ブックマークした数も表示されません。」は `aria-describedby` と `title`）。並びは本文、いいねの行、ブックマークの行、コメント、このノートへのリンク。持ち主でない人には、コメントの見出しの下に「質問や感想を書いてください。コメントは書いた人に通知され、このノートを読む人にも見えます。」。書いた人が無効（退職者）なら、いいねの隣は「数は全員に見えます」（全文は「参考になったら押してください。数は全員に見えます（押した人の名前は表示されません）。」）、コメントの見出しの下は「質問や感想を書いてください。コメントは、このノートを読む人に見えます。」（無効な人には通知のメールを送らないので、知らせるとは書かない）。押すと `button "いいね <数+1>"`（`aria-pressed="true"`）になり、読み込み直しても残る。もう一度押すと戻る。持ち主にも同じボタンを出し、隣の説明は出さない（ボタンに `aria-describedby` もない）。
- `web-comment-likes`: 読む画面のコメントと返信の `article` ごとに、「返信」「編集」「削除」の並びの先頭に `button "いいね <数> <書いた人>のコメント <冒頭> #<順番>"`（見た目はハートと数だけ）。自分のコメントにも、受け付けないノートにも出る。ほかの人のコメントなら `title` に「参考になったら押してください。…」。編集している間は隠れる。できなければその並びの下に `alert`。
- `web-likes-side`: 読む画面の `complementary "ノートの操作"` に `button "いいね <数>"` と `button "ブックマーク <題> #<番号>"`（見た目はアイコンと数だけ）。その間の `link "コメント <数> 件"` でコメント欄の見出しへ移る。返信は数え、削除の印は数えない。最後の `button "ノートのリンクをコピー"` を押すと、最新のバージョンと表示中のバージョンの全文のどちらを共有するか選べる。最新のバージョンはコメントや見出しの指定がない `<画面>/notes/<id>`、全文は `<画面>/notes/<id>/revisions/<番号>?view=full` がクリップボードに入り、失敗したら選んだ URL が出る。「指定した人だけ」のノートを改訂すると、閲覧だけの人は以前の版を開けないと選択前に知らせる。読者で改訂前の全文を開けること、改訂を公開した後は同じリンクで本文を読めず、最新のリンクでは新しい本文を読めることを確かめる。狭い画面でも両方のボタンの文字が重ならない。幅 1024px 以上では本文の面の左の外、それより狭いと画面の左下に出て、どこまで送っても画面の中にある。狭い画面では、コメントを書く欄にフォーカスがある間は隠れる。いいねとブックマークは、どちらを押しても、本文の下のボタンと状態と数がそろう。できなければ押したボタンのそばだけに `alert`。Playwright では同じ名前のボタンが 2 つあるので、`getByRole('complementary', { name: 'ノートの操作' })` か本文の下かを絞って押す。

## How to get to it (user POV)

- Bearer トークン（`notes:write`）か、画面のログインのセッションで `PUT` / `DELETE /api/v1/notes/<id>/like`。MCP では `change_like`（ノートとコメント）。
- 画面の読む画面（`/notes/<id>`）の本文の下のボタン。

## Driving it with verify.sh

Preconditions:

- `$V doctor` がすべて `ok`。`$V sql "select count(*) from likes"` が `0`。
- `W=$($V token alice notes:write)`、`B=$($V token bob notes:write)`。alice のトークンでノートを作り、`POST /notes/<id>/publish`（`-H 'content-type: application/json' -H 'if-match: 0' -d '{"visibility":"public","publishedRevision":null}'`）で公開する。
- 画面の操作は [web-notes.md](./web-notes.md) の前提と同じ（`<名前>@example.com` に届いたコードでログインし、playwright で ARIA の役割と名前で探す）。

- **付ける。** `$V capture likes-put -X PUT -H "authorization: Bearer $B" http://localhost:18787/api/v1/notes/<id>/like`。200 で `{"count":1,"liked":true}`。もう一度送っても同じで、`$V sql "select count(*) from likes"` は `1`。
- **持ち主から見る。** `$V capture likes-get -H "authorization: Bearer $W" 'http://localhost:18787/api/v1/notes/<id>?format=none'`。`"likes":{"count":1,"liked":false}`、`"permissions":{"edit":true,"like":true}`。
- **自分のノート。** `$V capture likes-own -X PUT -H "authorization: Bearer $W" …/like`。200 で数が 1 増え `"liked":true`。`$V capture likes-own-undo -X DELETE …` で戻す。
- **取り消す。** `$V capture likes-delete -X DELETE -H "authorization: Bearer $B" …/like`。200 で `{"count":0,"liked":false}`。`likes` は 0 行。
- **フォームの POST は止まる。** bob のログインのセッションの Cookie（[auth.md](./auth.md) の `S`）で `$V capture likes-cross-site-post -X POST -H "cookie: __Host-knowledge-session=$S" -H 'content-type: application/x-www-form-urlencoded' -H 'origin: https://evil.example' -d 'a=1' …/publish`。403 で「ほかのサイトからのフォーム送信は受け付けません」。Bearer トークンの要求は Cookie で認証しないので、この確かめを受けない。
- **画面。** bob で `/login?next=%2Fnotes%2F<id>` からログインする。`button "いいね 0"` を押すと `button "いいね 1"`（ハートが塗りつぶしになる）（`aria-pressed="true"`）、読み込み直しても同じ。alice で開くと `button "いいね 1"`（`aria-pressed="false"`、隣の説明なし）。押すと `button "いいね 2"`、もう一度押すと戻る。bob でもう一度押すと `button "いいね 0"`。どちらのコンソールにもエラーはない。スクリーンショットは `web-likes-<小機能>.png`。

## Gotchas

- `$V token` で作った alice と、画面でログインした alice はアドレスで同じユーザーになるので、画面の alice は持ち主として見える。
- 押したあとの数は API の応答で出す。ほかの人が同時に押した分も応答の数に入る。
