# 版の履歴と復元

ノートの版の一覧を見て、1 つの版の全文とほかの版からの行ごとの差分を読み、過去の版に戻す。版は編集のひとまとまり（編集が止まった、セッションが長すぎた、「公開する」）、AI の書き込み、版の復元ごとに 1 つでき、自動保存の 1 回ごとにはできない。持ち主にはすべての版を、ほかの人には `GET /notes/<id>` で読めるときだけ、ほかの人に見せた版（公開ノートで公開した版と、公開ノートにしたときの公開中の版。`note_revisions.shared_chars_added` が空でない版）だけを見せ、追加・削除文字数は 1 つ前に見せた版と比べる（管理者も同じで、他人の非公開ノートは 404）。過去の版に戻すと、版の題と本文を下書きに書き、戻した内容を新しい版（きっかけ `restore`）にする。編集中のセッションがあれば、戻す前の下書きを先に割り込みの版（`interrupted`）にする。バージョン番号は照合せずに上げ、公開中の版は変えない。行は `note_revisions`。画面は読む画面と書く画面の「履歴」から、版の一覧（`/notes/<id>/revisions`）と版の画面（`/notes/<id>/revisions/<number>`）を開く。

## Sub-features

- `revisions-list`: `GET /notes/<id>/revisions` は 200 で `{"publishedRevision":…,"revisions":[…]}`。番号の大きい順にすべて、本文なし。各版は `number`・`title`・`authorType`・`trigger`・`charsAdded`・`charsRemoved`（前の版と比べた数）・`startedAt`・`endedAt`・`createdAt`。開いているセッションはまだ版ではないので並ばない。
- `revisions-list-others`: ほかの人（Cookie でも Bearer でも）には見せた版だけが並ぶ。編集の区切りや AI の書き込みで残った公開しなかった版と、非公開のうちに公開した版（公開ノートにしたときに公開中でなかったもの）は並ばないので、番号が飛ぶ。`charsAdded`・`charsRemoved` は 1 つ前に見せた版（最初に見せた版は空の本文）と比べた数。まだ公開していないノート・他人の非公開ノート（管理者でも）・ゴミ箱のノート（持ち主でも）は 404 `NOT_FOUND`。
- `revisions-get`: `GET /notes/<id>/revisions/<number>` は版の全文（`markdown`・`tags`・`emoji`・`aiGenerated`）。`?diff=<番号>` を付けると `diff: {"base","title","lines":[{"op":"equal"|"delete"|"insert","text"}]}` を添える。付けなければ `diff` はない。
- `revisions-get-hidden`: ほかの人が見せていない版（公開中の版より古くても新しくても）を読むか、比べる版にすると 404（ない版と同じ）。見せた版の `charsAdded`・`charsRemoved` は一覧と同じ。ない版も 404、`0` や数でない番号は 400 `BAD_REQUEST`。
- `revisions-get-no-view`: トークンで版を読んでも `note_views` に記録しない。
- `revisions-restore`: `POST /notes/<id>/revisions/<number>/restore` に確認した下書きの `version` を `If-Match` で送り、本文は `{}`（`content-type: application/json`）。200 で下書き（`GET /notes/<id>/draft` と同じ形）、`version` が 1 上がり、`publishedRevision` はそのまま。画面のセッションなら版は `human`、トークンなら `agent`（`token_id` 付き）で、`notes.last_edited_by_type` も同じになる。
- `revisions-restore-session`: 編集中のセッションがあれば、戻す前の下書きで `interrupted` の人の版ができてから `restore` の版ができる。戻す前のバージョン番号で自動保存すると 409 `CONFLICT`。
- `revisions-restore-unchanged`: 下書きの題と本文がもう戻す版と同じなら、200 で同じ下書きを返し、版もバージョン番号も増えない。
- `revisions-restore-denied`: 持ち主でも共同編集者でもなければ 403 `FORBIDDEN`（読めるノート）か 404。`notes:read` だけのトークンは 403、認証なしは 401、ない版は 404、Content-Type のない POST は CSRF の確かめで 403。どれも何も書かない。
- `web-revisions-list`: `/notes/<id>/revisions` に `heading "変更履歴"` と、版を新しい順に `link "バージョン <番号> <題>"` と、書いた人（人のページへのリンク。AI の版はトークンの持ち主）と、きっかけ（`自動作成`・`公開・確定`・`AI による編集`・`復元`・`編集途中の下書き`。名前は apps/web/lib/revision-display.ts）、日本時間の日時、`+足した −消した`、公開中の版に「公開中」（非公開か、共有相手がいない限定公開なら「確定済み」）、AI の版に「AI」。持ち主には「編集を止めてしばらくたつか、公開すると、変更が新しいバージョンとして記録されます。」、版のないノートでは「まだ変更履歴はありません。」。ほかの人には見せた版だけが並ぶ。
- `web-revisions-diff`: 全文の「現在のノートを開く」で最新の本文に移る。原文は改訂前のまま。「情報が古い」の注意と、今の閲覧者が読める後継だけを別に示す。後継を非公開にして読み直すと、他の人には注意だけが残る。 `/notes/<id>/revisions/<number>` は、版の一覧で 1 つ前に並ぶ版（持ち主には版 `<number - 1>`、ほかの人には 1 つ前に見せた版）からの行ごとの差分（足した行は `ins`、消した行は `del`）。変わった行の前後 3 行より離れた同じ行は `details` の「変わっていない N 行」に畳み、押すと開く。題が変わっていれば「題を「…」から「…」に変えました。」。最初の版は「最初のバージョンです。」とすべて足した行（ほかの人に最初に見せた版が版 1 でなければ「これより前に閲覧できるバージョンはありません。」）。`link "全文"`（`?view=full`）で Markdown の全文、`link "← バージョン N"`・`link "バージョン N →"` で一覧に並ぶ前後の版（ほかの人には見せた版だけをたどる）。読めない版・ない版・数でない番号は 404 の画面。
- `web-revisions-compare`: 差分の上に `region "比べているバージョン"` で「比較元（−）」と「比較先（＋）」の版・題・きっかけ・日時・公開中・AI（文字数は出さない）と、「…内容の正しさや、いまも有効かどうかを示すものではありません。」。古い版が 2 つ以上並べば「比較元のバージョン」の選択と `button "このバージョンと比べる"`（`?from=<番号>` で開き直す）。「変更点」「全文」の切り替えのリンクは `?from=` を残す。`?from=` で一覧に並ぶ古い版を選ぶと、間の版を飛ばして直接比べ、「この差分は、バージョン M からバージョン N までの変更をまとめたもので、次のバージョンを含みます: バージョン …」（AI の版に AI）。ほかの人は見せていない版（作業版）にだけ書いて消した行を見ない。`?from=` が読めない版かこの版より古くない版なら `status`「バージョン M とは比べられません。…代わりに 1 つ前のバージョン K と比べています。」と、この版が公開中でなければ `link "公開中のバージョン P を読む"`（非公開か、共有相手がいない限定公開なら「確定済みのバージョン P を読む」）。本文が変われば「+ はバージョン N で足した行（追加 X 行）、− はバージョン M から消した行（削除 Y 行）です。」、行には読み上げ用に「追加: 」「削除: 」。足した・消した行に画像・表・`/files/` のリンクがあれば `note`「図・表・添付が変わっています。…両方のバージョンを確認してください。」と `link "比較元: バージョン M の全文"`・`link "比較先: バージョン N の全文"`、画像か添付なら「古いバージョンの図や添付は…開けないことがあります。」。
- `web-revisions-restore`: 持ち主にだけ `button "このバージョンに戻す"`。押すと `alertdialog`「バージョン N に戻しますか？」と、いまの下書きが版に残ること、公開するまで下書きのままであること。確定すると `POST .../restore` を送って `/notes/<id>/edit` に移り、題と本文がその版になる。下書きがもう同じでも書く画面へ移る（版は増えない）。送れなければ `alert`「バージョンを戻せませんでした。もう一度試してください。」で、画面はそのまま。

## How to get to it (user POV)

- Bearer トークン（一覧と取得は `notes:read`、復元は `notes:write`）か、画面のログインのセッションで、REST の `/api/v1/notes/<id>/revisions`・`/revisions/<number>`・`/revisions/<number>/restore`。
- 画面は、読む画面（だれにでも）と書く画面の `link "履歴"`。
- MCP では `list_revisions`・`get_revision`・`get_revision_diff`・`restore_revision`。

## Driving it with verify.sh

Preconditions:

- `$V doctor` がすべて `ok`。`$V sql "select count(*) from note_revisions"` が `0`。
- `SA=$($V login alice)`、`SB=$($V login bob)` でセッションの値を取る（[auth.md](./auth.md)）。`W=$($V token alice notes:write)`、`BR=$($V token bob notes:read)`。
- 版の行を見る SQL: `$V sql "select number, trigger, author_type, token_id is not null, chars_added, chars_removed from note_revisions where note_id = '<id>' order by number"`。

- **版を作る。** alice の Cookie で `POST /notes`（`{"title":"版の検証","markdown":"一行目\n二行目\n三行目"}`）、`PATCH`（`if-match: "0"`、二行目を書き直す）、`POST /publish`（`if-match: "1"`、`{"visibility":"public","publishedRevision":null}`）、もう一度 `PATCH`（`if-match: "1"`、四行目を足す）。版は 1 つ（`publish`、`human`、15 / 0）で、`notes.session_started_at` が入っている。
- **一覧。** `$V capture revisions-list-owner -H "cookie: __Host-knowledge-session=$SA" $API/notes/<id>/revisions`。`publishedRevision: 1` と版 1 だけ（開いているセッションは並ばない）。
- **セッションがあるまま戻す。** `$V capture revisions-restore -X POST -H 'if-match: "2"' -H "cookie: __Host-knowledge-session=$SA" -H 'content-type: application/json' -d '{}' $API/notes/<id>/revisions/1/restore`。200 で `version: 3`、`markdown` が版 1 の本文、`hasUnpublishedChanges: false`、`publishedRevision: 1`。版の行に `2 | interrupted | human | f | 7 | 0` と `3 | restore | human | f | 0 | 7` が増え、セッションは閉じている。`outbox_events` に `note.revision_created` が 2 行増える。
- **古いタブ。** `if-match: "2"` の `PATCH` と版 1 の復元はどちらも 409 で、`data.current.version` が 3。
- **同じ中身に戻す。** `if-match: "3"` でもう一度版 1 に戻すと 200 で `version: 3` のまま。版の行は 3 行のまま。
- **トークンで戻す。** `-H "authorization: Bearer $W"` と `if-match: "3"` で版 2 に戻すと 200 で `version: 4`、`lastEditedByType: "agent"`。版の行に `4 | restore | agent | t | 7 | 0`。
- **ほかの人の一覧。** bob の Cookie か `$BR` で一覧を読むと `publishedRevision: 1` と版 1 だけ。持ち主には 4・3・2・1 の順。
- **差分。** `$V capture revisions-get-diff -H "cookie: __Host-knowledge-session=$SA" "$API/notes/<id>/revisions/2?diff=1"`。`diff.lines` が `equal` 3 行と `insert "四行目を足した"`。bob が `revisions/2` か `revisions/1?diff=2` を読むと 404。`revisions/99` は 404、`revisions/0` は 400。
- **見せた版だけ。** 新しいノートで、`$W` の `POST /notes`（`{"title":"仮説","markdown":"原因は担当者の設定ミスの可能性あり"}`。版 1、AI）、alice の Cookie で `PATCH`（`if-match: "0"`、題と本文を書き直す）と `POST /publish`（`if-match: "1"`。版 2）、`$W` で `PATCH`（`if-match: "1"`。版 3、AI）、alice の Cookie で `PATCH`（`if-match: "2"`）と `POST /publish`（`if-match: "3"`。版 4）。bob の一覧は版 4 と版 2 だけで、版 4 の `charsAdded`・`charsRemoved` は版 2 と比べた数、`revisions/4?diff=2` は 200、`revisions/4?diff=3`・`revisions/3`・`revisions/1`・`revisions/2?diff=1` は 404。持ち主の一覧は 4・3・2・1。`$V sql "select number, shared_chars_added, shared_chars_removed from note_revisions where note_id = '<id>' order by number"` で、版 2 と版 4 だけに数が入っている。画面では bob の版 4 が「版 2 からの変更です。」と `link "← バージョン 2"`、版 2 が「これより前に閲覧できるバージョンはありません。」と `link "バージョン 4 →"`、版 3 は 404 の画面。
- **非公開のうちに公開した版。** `{"visibility":"private"}` で作って公開（版 1）、書き直して公開（版 2）してから `PUT /visibility` で `public` にすると、bob の一覧は版 2 だけ。公開ノートで書き足して公開（版 3）すると 3・2 で、版 1 は 404。
- **閲覧に数えない。** `$BR` で `revisions/1?diff=1` を読む前後で `$V sql "select count(*) from note_views"` が同じ。
- **断られる。** alice の Cookie で If-Match がなければ 428。以降は `if-match: "4"` を付ける。bob の Cookie での復元は 403、`$BR` は 403、認証なしは 401、`revisions/99/restore` は 404、Content-Type なしの Cookie の POST は 403。版の行とバージョン番号は変わらない。
- **管理者でも読めない。** alice のトークンで作って公開し、`PUT /visibility` で `private` にする。`$V sql "update users set role = 'admin' where handle = 'bob'"` のあと、bob の Cookie の一覧と `revisions/1` は 404。持ち主の一覧は版 1。戻すときは `role = 'member'`。
- **ゴミ箱。** `DELETE /notes/<id>` のあと、持ち主の一覧と復元は 404。

### 画面

`$V up` のあと、alice で作る・自動保存・公開・書き足して公開・さらに書く（セッションは開いたまま）までを書く画面で操作し、別のタブで同じノートの書く画面を開いておいてから、「履歴」→ 版 2 の差分（畳む・開く）→ 全文 → 版 1 → 「このバージョンに戻す」を通す。

- 戻したあとの持ち主の一覧は 4・3・2・1 で、きっかけが `復元`・`編集途中の下書き`・`公開・確定`（公開中）・`公開・確定`。書く画面は版 1 の題と本文。
- 開いておいたタブで打つと、次の自動保存で `alert`「ほかの画面で更新されています…」。
- もう一度版 1 に戻すと書く画面へ移り、`version` も版の数も変わらない。
- bob の一覧は版 2（公開中）と版 1 だけで、版 2 の画面に `button "このバージョンに戻す"` も `link "バージョン 3 →"` もない。`revisions/3`・`revisions/abc`・未公開のノートの一覧は 404 の画面。

## Gotchas

- 戻した直後の `hasUnpublishedChanges` は、戻した中身が公開中の版と同じなら `false`。版は増えていても、公開し直すものはない。
- 版の `startedAt`・`endedAt` は、人の版なら編集セッションの開始と最終の自動保存、AI の版と復元の版は書いた時刻。割り込みの版の `createdAt` は、割り込んだ復元（か AI の書き込み）の時刻になる。
- 復元の `If-Match` は戻す版の番号ではなく、確認した下書きの `version`。確認後に別の画面で保存すると 409 になり、下書きも履歴も変わらない。最新の下書きを確認してからページを再読み込みすれば復元できる。
- 画面のセッションの `POST` は Content-Type がないと CSRF の確かめで 403 になる。本文が要らなくても `-H 'content-type: application/json' -d '{}'` を付ける。
- 古い版でだけ使っていた画像は、ほかの人には `/files` で 404 になりうる（版ごとの添付の記録 `revision_attachments` は、使われないファイルを消さないためのもので、読めるかの判定には使わない）。
- 画面の操作では、Next.js が前のページを隠して残すので、`main` を `getByRole('main')` で取る（`locator('main')` は隠れた前のページにも当たる）。
