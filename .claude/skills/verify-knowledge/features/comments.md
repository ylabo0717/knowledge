# コメント

読めるノートに Markdown のコメントを書き、返信し、自分のコメントを編集・削除する。持ち主も自分のノートに書ける。`GET /api/v1/notes/<id>/comments` で一覧を読み、`POST` で書く。`PATCH` / `DELETE /api/v1/comments/<コメントの id>` で書いた本人だけが編集・削除する。返信は 1 段だけで、本文は前後の空白を除いて保存し、書いたとき（投稿と編集）にノートの公開と同じ変換で HTML にして `html` で返す（id には `comment-<コメントの id>-` が付く）。本文の `@ユーザー名` は有効な人のページへのリンクになり、その人に知らせる（[notifications.md](./notifications.md) の `notifications-mention-comment`）。変換しきれなければ 422 `BODY_TOO_COMPLEX`。画面のセッションで書けば人（`authorType: human`）、トークンなら AI（`agent`）のコメントで、人のコメントだけが書いた人の草に入る。削除は行を残して本文を空にし、返信が残っていれば一覧に印（`deleted: true`）で残る。行は `comments`。読めないノートは `GET /notes/<id>` と同じく 404。ノートを完全に消すと、`note.purged` を受けてそのノートのコメントも消える。画面では読む画面のいいねの下に「コメント」の欄を出す。

## Sub-features

- `comments-post`: `POST /notes/<id>/comments`（`{"body":"…"}`）は 201 で、書いたコメント（`deleted:false`、`parentId:null`、書いた人、`authorType`、前後の空白を除いた `body`、`createdAt`、`editedAt:null`、`permissions.edit:true`）。
- `comments-list`: `GET /notes/<id>/comments` は 200 で `{"comments":[…]}`。返信でないコメントを古い順に並べ、返信はそれぞれの `replies` に古い順。`permissions.edit` は要求した人のコメントだけ `true`。ページ送りはしない。
- `comments-list-count`: 一覧と同じ見出し（`GET /notes`・`/search`・`/feed`・`/me/follows/notes`・`/me/bookmarks`・`/notes/<id>/backlinks`・`/notes/link-previews`・`/me/insights`）に `commentCount`（返信と AI のコメントも含む、削除していないコメントのいまの数。なければ 0。まだ公開していないノートも 0）。削除して印だけが残ったコメントは数えない。`GET /notes/<id>` と、`GET /changes` の `note` は `commentCount` を持たない（コメントは変更にならない）。`$V sql "select note_id, count(*) from comments where deleted_at is null group by 1"` と合う。
- `comments-reply`: `parentId` に返信でないコメントを付けると返信になる。返信への返信、ほかのノートのコメント、削除したコメント、ないコメントは 422 `INVALID_PARENT`。
- `comments-quote`: 投稿に `quote`（`{"exact":"選んだ文","prefix":"すぐ前の文字","suffix":"すぐ後の文字","revision":<読んでいた版の番号>}`）を付けると、本文の文を引用したコメントになり、201 の応答と一覧に同じ形で返る（付けなければ `quote:null`）。`exact` は前後の空白を除いて 1〜1000 文字、`prefix`・`suffix` は 32 文字までで、外れるか値が欠ければ 400。`parentId` と一緒に付けるか、`revision` が自分に読める公開した版でなければ 422 `INVALID_QUOTE`（編集の区切りでできただけの版は持ち主でも、非公開のうちに公開した版は持ち主のほかの人が）。持ち主が非公開のうちに公開した版を引用したコメントは、公開したあとほかの人の一覧では `prefix` と `suffix` が空で `start` は返さない。同文の位置 `start` と、選択した文字の中での取消線の範囲 `strikes` は任意。取消線なしは空配列、旧形式で不明なら省略。引用した文が本文にあるかは調べない。`PATCH` に `quote` を付けても変わらず、削除すると `comments` の `quote_exact`・`quote_prefix`・`quote_suffix`・`quote_revision`・`quote_start`・`quote_strikes` が空になる。
- `comments-idempotency`: `POST` に `Idempotency-Key` ヘッダー（空白を除く ASCII の 1〜255 文字）を付けると、同じ人が同じ値で同じ中身（ノート・`parentId`・前後の空白を除いた `body`・`quote`）を送り直しても 201 で先のコメントを返し、`comments` の行も `outbox_events` の `comment.posted` も増えない（書いたあとに返信先が削除されていても）。書いたあとに編集・削除していれば 409 `CONFLICT` で、`data.current` にいまのコメント（削除したなら `{"id","deleted":true,"createdAt"}`）。中身が違えば 422 `IDEMPOTENCY_KEY_REUSED`。ほかの人の同じ値と、新しい値の同じ本文は、別のコメントになる。付けなければ送るたびに増える。形の正しくない値は 400。
- `comments-closed`: 持ち主が `PUT /notes/<id>/accepts-comments` に `{"acceptsComments":false}` を送ると、持ち主も含めてだれの `POST /notes/<id>/comments` も（`parentId` を付けた返信も、トークンでも画面のセッションでも）403 `COMMENTS_CLOSED` で、`comments` の行も `outbox_events` も増えない。すでにあるコメントは一覧に残り、書いた人は `PATCH`・`DELETE` できる。先に書けていた投稿を同じ `Idempotency-Key` で送り直すと、これまでどおり 201 で先のコメント。`{"acceptsComments":true}` に戻すと書ける。設定そのものは [notes.md](./notes.md) の `notes-accepts-comments`。
- `comments-edit`: `PATCH /comments/<cid>`（`{"body":"…"}`）は 200 で、`body` と `editedAt` が変わる。ほかの人は持ち主や管理者でも 403 `FORBIDDEN`。削除したコメントは 404 `COMMENT_NOT_FOUND`。`baseEditedAt`（もとにしたコメントの `editedAt`。編集していなければ `null`）を付けると、いまの `editedAt` と違うときは 409 `CONFLICT` で何も変わらず、`data.current` にいまのコメント。付けなければ照合せずに上書きする。
- `comments-mention`: 本文に `@bob` と書くと、`html` に `<a href="/users/bob" class="mention">@bob</a>`、`comments.mentioned_user_ids` に bob の ID。いない人・無効な人の `@…` は文字のまま。投稿も編集も同じで、人を呼ぶ本文に編集したときだけ `outbox_events` に `comment.edited` が増える（人を呼ばない編集では増えない）。画面の `textbox "コメント"` で `@` のあとに候補が出るのは [links.md](./links.md) の `web-mention-complete` と同じ。
- `comments-pages`: 一覧は 1 ページに `limit`（1〜100、既定 100）件までで、返信も数え、削除したコメントの印は数えない。本文と HTML が合わせて 4 MiB を超えるときは、`limit` より少なく返す。続きがあれば `nextCursor` を `cursor` に付けて読む。返信の途中から続くページは、返信先のコメントをもう一度先頭に入れ、これも数えない。`commentCount` はどのページでも全体の数、`commentVersion` は先頭のページだけで、続きは `null`。ほかのノートのコメントから作った `cursor` は 400。画面は先頭のページを出したまま続きをすべて読み、その間は一覧の下に「読み込み中」を出して見出しに件数を出さない。`?comment=<id>` の先が続きにあっても、読み終えると移る。
- `comments-delete`: `DELETE /comments/<cid>` は 204。何度送っても 204。返信が残っていれば一覧に `{"id","deleted":true,"createdAt","replies":[…]}` で残り、なければ一覧から消える。削除した返信は返さない。`comments` の行は残り、`body` と `mentioned_user_ids` は空、`deleted_at` が入る。
- `comments-validation`: 本文が空か空白だけなら 400 `BAD_REQUEST`。
- `comments-not-found`: ない・他人の非公開・まだ公開していない・ゴミ箱のノートは、一覧と投稿が 404 `NOT_FOUND`。そういうノートのコメントと、ないコメントの編集・削除は 404 `COMMENT_NOT_FOUND`。
- `comments-auth`: トークンなしは 401。一覧は `notes:read`、投稿・編集・削除は `notes:write` が要り、足りなければ 403。
- `comments-contributions`: `GET /me/insights` の `contributions` に、画面で書いた削除していないコメントを書いた日（日本時間）ごとに足す。AI のコメントと削除したコメントは数えない。コメントは書いた人の草に入り、ノートの持ち主の草には入らない。
- `comments-purge`: ゴミ箱から完全に消したノートのコメントは、`note.purged` の配信で返信も含めて消える。ほかのノートのコメントは残る。
- `web-list-comments`: 一覧のカード（トップ・検索・タグ・人・ブックマーク・バックリンク）のいいねの数の隣に、公開したノートなら 0 でも吹き出しと数の `link "コメント <数> 件"`（英語は `<数> comments`）。押すと `/notes/<id>#note:comments` に移り、`heading "コメント"` がヘッダーの下に見える。検証用の DB の `notes` を 1 秒ロックして読み込み中の形を先に出しても、一覧を下まで送ってから押しても同じ。戻るとフォーカスは押した数に戻り、進むと離れたときの位置のまま（欄へ飛び直さない）。カードのほかの所は、これまでどおり本文の先頭へ移る。まだ公開していない自分のノートのカードには出さない。
- `web-comments-setting`: 持ち主の読む画面の `heading "コメント"` の下に `switch "コメントを受け付ける"`（ほかの人には出ず、代わりに「質問や感想を書いてください。…」）。オフにするとすぐに送り、読み込み直さなくても、書く欄と「返信」が消えて「このノートではコメントを受け付けていません。」が出る。コメントが 1 件もなければこの文だけで、「まだコメントはありません。」は出ない。ほかの人が開いても同じ文が出て、自分のコメントには「編集」「削除」が残る。送れなければ元に戻り、`alert`「コメントを受け付けるかどうかを変更できませんでした。…」。ほかの人が前から開いていた画面で「コメントする」を押すと、`alert` に同じ「…受け付けていません。」が出て、欄の原稿は残る。
- `web-comments`: 読む画面のいいねの下に `region "コメント"`。コメントは `article "<書いた人>のコメント <冒頭> #<順番>"` で、書いた人（無効なら「退職者」）、AI のコメントなら `AI` の印（`title` は「AI が書いたコメント」）、日時（日本時間）、編集していれば「編集済み」、改行をそのまま出した本文。返信でないコメントに `button "返信 <書いた人>のコメント <冒頭> #<順番>"`、自分のコメントに `button "編集 <書いた人>のコメント <冒頭> #<順番>"` と `button "削除 <書いた人>のコメント <冒頭> #<順番>"`。削除したコメントの印は「このコメントは削除されました」。下に `textbox "コメント"` と `button "コメントする"`（空白だけなら押せない）。書いたあと一覧を読み直せなければ `alert`「保存しましたが、一覧を再読み込みできませんでした。」と `button "再読み込み"`。投稿・返信の応答だけを失う（`route.fetch()` してから `route.abort()`）と、欄に原稿が残り、`alert`「保存できたかを確認できませんでした…同じ内容で送り直しても、二重には投稿されません。」。そのまま送り直すと同じ `Idempotency-Key` で送り、コメントは 1 件。一覧の取得が遅れた・失敗したときは [web-notes.md](./web-notes.md) の `web-notes-read-sections`。 書く欄の案内は「コメントを書く」で、「見出し」のメニューはない。Ctrl+Enter（macOS は Cmd+Enter）でも送れ、空か添付の送信中は何もしない。
- `web-comments-kept`: 書いている間に、ほかの画面でコメントが変わっても、書いたものは残る。返信先が削除されたあとに下の欄から別のコメントを書くと、スレッドは「このコメントは削除されました」になって `textbox "返信"` と書きかけが残り、「返信する」で「返信先のコメントが見つかりません。…」。同じコメントを 2 つの画面で編集すると、あとの画面の「保存する」は保存せずに「このコメントはほかの画面で編集されていたため、保存していません。…」と「最新の内容」（Markdown の原文）を出し、もう一度押すと上書きする。
- `web-comments-quote`: コメントを受け付けるノートの本文で文を選ぶと、そばに `button "コメント"`（`title` は「選んだ文にコメントを書く（Alt+F10 でこのボタンに移動）」）。マウスでは離してから選択の上に、指の画面（`hasTouch: true`・`isMobile: true`）では選択の 32px 下に出る。押すと選択が解けて、書く欄の上に `blockquote` で引用と `button "引用を外す"` が出て、欄にフォーカスが移る（書きかけは残る）。タイトル・見出し「コメント」・ほかのコメント・図だけの選択、Ctrl+A、受け付けないノートでは出ない。1,000 文字を超えると、ボタンの代わりに「コメントできるのは 1,000 文字までの文です」。Esc で消え、選択は残る。一覧では `article` の中に `blockquote`（3 行まで。文字のまま）が出て、中の `button "本文のこの文へ移動"`（名前には引用した文が続く） を押すと本文のその文へ移り、3 秒だけ淡い青で塗られる（`CSS.highlights.has('quoted-passage')`）。閉じた折りたたみの中なら開く。引用した箇所を特定できなければ `status`「いまの本文では引用した箇所を特定できません」と、読める版なら `link "引用元: バージョン N の全文"`。
- `web-comment-link`: どのコメントと返信にも `button "リンクをコピー <書いた人>のコメント <冒頭> #<順番>"`（削除した印にはない）。押すとクリップボードに `http://localhost:13000/notes/<id>?comment=<cid>` が入り、ボタンが 2 秒だけ「コピーしました」になる。狭い画面（640px 未満）ではアイコンだけで、読み上げ名には同じ対象が付く。クリップボードを使えなければ `alert`「コピーできませんでした。…」と `textbox "コメントのリンク"`。そのリンクを開くと、コメントがヘッダーの下に見え、`article` にフォーカスがあり、吹き出しが少しの間だけ囲まれる。ログインしていなければ、ログインのあと同じコメントに着く。削除したコメントは、返信が残っていれば印へ、なければ `heading "コメント"` へ移って `status`「リンク先のコメントは見つかりません。…」。戻る・進むでは移らない。

## How to get to it (user POV)

- Bearer トークンか、画面のログインのセッションで `GET` / `POST /api/v1/notes/<id>/comments`、`PATCH` / `DELETE /api/v1/comments/<cid>`。MCP では `list_comments`（書くツールはない）。
- 画面の読む画面（`/notes/<id>`）の「コメント」の欄。

## Driving it with verify.sh

Preconditions:

- `$V doctor` がすべて `ok`。`$V sql "select count(*) from comments"` が `0`。
- `W=$($V token alice notes:write)`、`B=$($V token bob notes:write)`、`R=$($V token bob notes:read)`。alice のトークンでノートを作り、`POST /notes/<id>/publish`（`-H 'content-type: application/json' -H 'if-match: 0' -d '{"visibility":"public","publishedRevision":null}'`）で公開する。
- 画面の操作は [web-notes.md](./web-notes.md) の前提と同じ（`<名前>@example.com` に届いたコードでログインし、playwright で ARIA の役割と名前で探す）。

- **空の一覧。** `$V capture comments-list-empty -H "authorization: Bearer $R" http://localhost:18787/api/v1/notes/<id>/comments`。200 で `{"comments":[]}`。
- **AI のコメントを書く。** `$V capture comments-post -X POST -H "authorization: Bearer $B" -H 'content-type: application/json' -d '{"body":"  AI からのコメント\n2 行目  "}' …/notes/<id>/comments`。201 で `"authorType":"agent"`、`"body":"AI からのコメント\n2 行目"`（前後の空白が除かれ、改行は残る）。
- **読み取りのトークン。** 同じ要求を `$R` で送ると 403 `FORBIDDEN`。`{"body":"  "}` は 400 `BAD_REQUEST`。どちらも `comments` の行は増えない。
- **画面で書く。** bob で `/login?next=%2Fnotes%2F<id>` からログインする。AI のコメントの `article` に `AI` の印。`textbox "コメント"` に改行を含む本文を入れて `button "コメントする"`。欄が空になり、`article "bobのコメント <冒頭> #<順番>"` に本文が改行のまま出る（本文の段落の `white-space` が `pre-wrap`）。自分のコメントに「返信」「編集」「削除」。
- **返信する。** alice でログインして開く。bob のコメントには「編集」「削除」がない。`button "返信 <書いた人>のコメント <冒頭> #<順番>"` を押すと `textbox "返信"` が開いてフォーカスが移る。打って `button "返信する"` を押すと欄が閉じ、`article "aliceのコメント <冒頭> #<順番>"` が返信として出る。返信には「返信」がない。
- **返信の返信。** `$V sql "select id from comments where parent_id is not null"` の id を `parentId` にして `POST`。422 `INVALID_PARENT`。
- **本文の文を引用する。** `$V capture comments-quote -X POST -H "authorization: Bearer $B" -H 'content-type: application/json' -d '{"body":"木曜では？","quote":{"exact":"金曜に出す","prefix":"次の版は","suffix":"。","revision":1}}' …/notes/<id>/comments`。201 で `quote` が送ったとおり。`"revision":9` に変えるか、`"parentId":"<cid>"` を足すと 422 `INVALID_QUOTE`。`$V sql "select quote_exact, quote_prefix, quote_suffix, quote_revision, quote_start, quote_strikes from comments"`。
- **画面で引用する。** bob でログインして開き、本文の文を `page.mouse` で端から端まで引いて選ぶ（`Shift+矢印` で広げてもよい。`selectionchange` は次の描画で届くので、押す前に少し待つ）。`button "コメント"` を押し、打って「コメントする」。alice でその文を書き直して公開し、bob で開き直して引用を押すと「いまの本文では引用した箇所を特定できません」と版のリンクが出る。前に別の文を足しただけなら、元の文が一つで前後も一致する場合はその文へ移る。前後が同じ二つの文を置き、後の文を引用すると、同じ版では後の文に移る。末尾に段落を一つ足して公開する。再読み込みして引用元の版へのリンクが出たら、引用を押し、後の文に移ることを確かめる。後の文だけを直して公開したら、先の文へ移らず、元の版へのリンクを出す。本文や表の取消線は引用にも残る。
- **送り直し（Idempotency-Key）。** `K=$(node -e 'console.log(crypto.randomUUID())')` で値を作り、`$V capture comments-idem -X POST -H "authorization: Bearer $B" -H 'content-type: application/json' -H "idempotency-key: $K" -d '{"body":"送り直し"}' …/notes/<id>/comments` を 2 回送る。どちらも 201 で同じ `id`。`$V sql "select count(*) from comments where idempotency_key = '$K'"` が 1、`$V sql "select count(*) from outbox_events where type = 'comment.posted' and payload->>'commentId' = '<cid>'"` も 1。`{"body":"別の本文"}` に変えると 422 `IDEMPOTENCY_KEY_REUSED`。`PATCH /comments/<cid>` で書き換えてから元の要求を送ると 409 `CONFLICT` で、`data.current.body` が書き換えた本文。`DELETE` してから送ると 409 で `data.current.deleted` が `true`。
- **ほかの人の編集。** その返信の id に `$B` で `PATCH`。403 `FORBIDDEN`。
- **編集する。** bob の画面で自分のコメントの `button "編集 <書いた人>のコメント <冒頭> #<順番>"`。`textbox "コメントを編集"` に本文が入ってフォーカスが移る。書き換えて `button "保存する"` を押すと、本文が変わり「編集済み」が出る。`$V sql "select body, edited_at is not null from comments where parent_id is null"`。
- **2 つの画面で編集する。** bob の画面を 2 つ開き、どちらも同じコメントの「編集」を押す。先の画面で保存し、あとの画面で別の内容を保存すると、409 で「保存していません」と先の画面の内容が出て、欄の文は残る。もう一度「保存する」を押すと上書きする。
- **人を呼ぶ。** `$B` で `{"body":"@alice さん、`@alice` と @nobody はそのまま"}` を `POST`。`html` のリンクは初めの `@alice` だけで、コードの中と `@nobody` は文字のまま。`$V sql "select cardinality(mentioned_user_ids) from comments where id = '<cid>'"` が 1。
- **削除する。** bob の画面で、返信のあるコメントの `button "削除 <書いた人>のコメント <冒頭> #<順番>"` を押すと `alertdialog "このコメントを削除しますか？"` が開き、フォーカスが `button "キャンセル"` に移る。`button "キャンセル"` か Esc なら何も変わらず、フォーカスが「削除」に戻る。`button "削除する"` を押すと削除する。「このコメントは削除されました」の印が残り、alice の返信は残る。返信のない AI のコメントを削除すると一覧から消える。`$V sql "select body, deleted_at is not null from comments order by created_at"` で、消した行の `body` が空で `t`。
- **何度でも 204。** `$B` で書いたコメントを `DELETE` すると 204、もう一度でも 204。続けて `PATCH` すると 404 `COMMENT_NOT_FOUND`。
- **草。** `$V login alice`・`$V login bob` でセッションを作り、`GET /me/insights`。alice は画面で書いた返信の 1 回が今日（日本時間）の `contributions` に入る。bob は画面のコメントを削除し、残りはトークン（AI）なので `[]`。
- **受け付けない。** alice でログインして `switch "コメントを受け付ける"` をオフにする。`$V sql "select accepts_comments, version from notes"` の `accepts_comments` が `f` で、`version` は変わらない。bob で開くと書く欄がなく、`$B` で `{"body":"書きたい"}` を `POST` すると 403 `COMMENTS_CLOSED`。もう一度オンにすると書ける。
- **完全削除。** 比べ役のノートにもコメントを書く。alice のトークンでノートを `DELETE` すると、一覧は 404 `NOT_FOUND`。[visibility-trash.md](./visibility-trash.md) の手順で `purge_after` を過去にして `notes.purge-trash` のジョブを入れる。数秒（イベントの配信）に `$V sql "select count(*) from comments where note_id = '<id>'"` が `0` になり、比べ役のノートのコメントは残る。

## Gotchas

- `$V token bob` を先に作ると bob の表示名は「検証 bob」で、ログインしても変わらない（ログインで初めてできた人は「bob」）。コメントの一覧の名前は users から引く。
- 削除の確かめは画面の中のダイアログ（`alertdialog`）で、`window.confirm` ではない。開いている間、`getByRole('button', { name: /^削除 / })` は確認の「削除する」と区別できる。
- 一覧は書く・変える操作のたびに API から読み直す。ほかの人が書いたコメントは、自分が何か書くか読み込み直すまで出ない。
