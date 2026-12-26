# 公開範囲の変更とゴミ箱

ノートの持ち主は、`PUT /api/v1/notes/{id}/visibility` で公開・指定した人だけ・非公開を切り替え、`PUT`・`DELETE /api/v1/notes/{id}/readers/{ユーザー名}` で指定した人だけのノートの読める人を足し引きし、`DELETE /api/v1/notes/{id}` でノートをゴミ箱に移し、`POST /api/v1/notes/{id}/restore` で戻す。`GET /api/v1/trash` は自分のゴミ箱を返す。どれもバージョン番号・題・本文・下書き・公開中の版を変えないので、`If-Match` は要らない。ゴミ箱のノートは、戻すまで本人にも読めず書けない（取得・下書き・一覧・検索・タグ・バックリンク・フィード・リンクの解決から外れ、MCP のツールでも見つからない）。移してから 30 日経つと、ジョブ処理の `notes.purge-trash`（毎時 0 分）がノートと版・タグ・自分から出るリンクとほかのノートから入ってくるリンクを完全に消す（リンク元の本文の HTML はそのまま）。待たずに消すなら、画面のログインの持ち主が `DELETE /api/v1/trash/{id}` で 1 件ずつ、ジョブと同じように消す。画面では、持ち主が読む画面で公開と非公開を切り替えて「ゴミ箱に移す」を押し、ゴミ箱の画面（`/trash`）で「戻す」か「完全に削除」。検索の索引は、アウトボックスの `note.visibility_changed`・`note.trashed`・`note.restored` を配るときにいまの状態から作り直す（数秒ほど。[worker-queues.md](./worker-queues.md)）。

## Sub-features

- `visibility-change`: `PUT /notes/{id}/visibility` に `{"visibility":"private","publishedRevision":<見ていた公開中の版の番号か null>}`（`public` も同じ）。`restricted` なら `readers`（ユーザー名の配列）で読める人をまとめて替えられ、知らない人がいれば 404 `READERS_NOT_FOUND`（`data.handles` にその人）で何も変えない。省くと、いまの `restricted` の一覧のまま。`confirmed`（見ていた `visibility`・`readers`・`coEditors`）を付けると、いまと違えば 409。`publishedRevision` を省くと 400、いまの公開中の版と違えば 409 `PUBLISH_TARGET_CHANGED`。`notes:write` が要る。200 で下書きを返し、`version`・`updatedAt`・`publishedRevision` は変わらない。`outbox_events` に `note.visibility_changed`。いまと同じ公開範囲なら何も書かずに 200。
- `visibility-readers`: `restricted` のノートに `PUT /notes/{id}/readers/bob` を `{"publishedRevision":<見ていた公開中の版の番号か null>}` で送ると、200 で下書きを返し、`readers` に bob が入る。`note_readers` に 1 行、`outbox_events` に `note.visibility_changed`。二度目は何もせず 200。いない人は 404 `USER_NOT_FOUND`、`restricted` でないか版が違えば 409 `PUBLISH_TARGET_CHANGED`。`DELETE` は 200 で `readers` から消える。`restricted` でなくすと行がすべて消える。
- `visibility-restricted`: 選ばれた人には `GET /notes/{id}`・一覧・検索・バックリンク・添付・`/changes`・MCP で公開ノートと同じに見え、`visibility: "restricted"` が付く。`readers` は返さない。版の履歴は公開中の版だけ。選ばれていない人（管理者も）には 404 で、どの一覧にも出ない。外すと、配る前から 404 になり、検索からも消える。読んでも `note_views` に行は増えない。
- `co-editors`: 非公開でないノートに `PUT /notes/{id}/co-editors/bob` を `{}` で送ると、200 で下書きの `coEditors` に bob が入る（`note_co_editors` に 1 行）。bob は `GET /notes/{id}/draft`・`PATCH`・`publish`・版の復元ができ、`GET /notes/{id}` の `permissions` が `{"edit":true,"manage":false,…}`。公開範囲・読める人・共同編集者・`DELETE` は bob には 403。非公開のノートでは 409 `NOTE_PRIVATE`、いない人は 404 `USER_NOT_FOUND`。`DELETE /notes/{id}/co-editors/bob` で外れ、非公開に変えても全員外れる。
- `web-co-editors`: 自分のノートの読む画面で、公開範囲が非公開でなければ、公開範囲の欄の下に `summary`「共同編集者: なし」（いれば「共同編集者: N 人」）が畳んで出る。開くと一覧と `combobox "共同編集者を追加"` があり、名前かユーザー名で探して選ぶとすぐ足され、`button "<名前>さんを外す"` で外れる。非公開にすると欄が消え、公開に戻すと「なし」に戻る。ほかの画面で非公開に変わっていれば（409 `NOTE_PRIVATE`）、足さずにいまの公開範囲とわけを出す。
- `co-editors-takeover`: bob が画面のログインで `PATCH` したあと、alice の `PATCH`・`publish`・版の復元（トークンでも）は 409 `NOTE_BEING_EDITED` で、`data.current.editing.editor` が bob。alice が Cookie で `POST /notes/{id}/takeover` を `{}` で送ると 200 で `editing` が alice（`lastEditedAt` は null）になり、`note_revisions` に `author_id` が bob の `interrupted` の版が 1 つ増える。そのあとの bob の `PATCH` は 409。トークンの takeover は 403。書かないまま 10 分止まれば、版を作らずに閉じる。
- `visibility-shared-notice`: 選んだ人の `GET /notifications` に `kind: "shared"` が 1 件と、メール「…を読める人にあなたを指定しました」。まだ公開していなければ公開したときに作る。外して選び直しても増えない。
- `co-editors-notice`: 共同編集者に選んだ人の `GET /notifications` に `kind: "invited"` が 1 件と、メール「…があなたを…の共同編集者に追加しました」。まだ公開していないノートでもすぐに届き、外して選び直しても 2 件目はできない。両方に選んでも `shared` は重ねない。設定の「共同編集者への追加」を切るとメールだけ止まる。
- `visibility-access`: 他人の公開したノートは 403、他人の非公開ノート・まだ公開していないノート・ゴミ箱のノート・ないノートは 404。トークンがなければ 401、`notes:read` だけなら 403。
- `trash-move`: `DELETE /notes/{id}` は 204 で本文なし。`notes:write` が要り、Content-Type も本文も要らない。`notes` の `deleted_at` に移した日時、`purge_after` にその 30 日後が入り、`outbox_events` に `note.trashed`。二度目は 404。他人の公開ノートは 403、他人の非公開ノートは 404。
- `trash-hidden`: ゴミ箱のノートは本人にも `GET /notes/{id}`・`/draft`・`/backlinks` が 404、`PATCH`・`publish`・`visibility` も 404。一覧・タグ・フィードからはすぐ消え、検索からもすぐ消える（索引の行は配ったときに消える）。
- `trash-list`: `GET /trash` は自分のゴミ箱のノートを `{"notes":[{id,title,provisionalTitle,deletedAt,purgeAfter}]}` で、移した日時の新しい順（同じなら ID の大きい順）にページ送りせずに返す。題は下書きの題で、空なら `provisionalTitle` に本文から作った仮見出し（応答は `private, no-store`）。`notes:read` が要る。他人のゴミ箱は見えない（管理者でも自分のものだけ）。
- `trash-restore`: `POST /notes/{id}/restore` は 200 で下書きを返し、`deleted_at` と `purge_after` が空に戻り、`outbox_events` に `note.restored`。公開範囲と公開中の版は移す前のまま。持ち主でなければ、ゴミ箱にあってもなくても 404。ゴミ箱にないノートは何もせずに 200。
- `web-visibility`: 読む画面の印の下に、持ち主にだけ `group "公開範囲"` の `radio "公開"`・`radio "指定した人だけ"`・`radio "非公開"`（いまの公開範囲に `checked`）。選ぶ・左右のキーで動かす・読める人を足し引きするだけでは送らず、`status` に「まだ反映していません。」、下に反映後に読める人、外れる人の数と名前（「読める人から外れる人: 1 人（bob）」「共同編集者から外れる人: …」）、`button "変更を反映"`・`button "キャンセル"` を出す。確定した版のあるノートで読める人が増えるときは、見えるようになるもの（「見えるようになるのは、バージョン N の内容です。」、公開に広げて、確定した版が 2 以降なら「前に「公開」にしていたときに見せたバージョンがあれば、変更履歴からまた読めるようになります。」、下書きが版と違えば「確定していない変更は反映しても見えません。…」（非公開と共有相手のいない限定公開を除き「未公開の変更は…」）と書く画面へのリンク、返信も入れた「コメント N 件も見えるようになります。」か「コメントはありません。」、指定した人だけなら「新しく読めるようになる人: N 人（…）」）も出す。選んだときに `GET /notes/{id}/comments` と `GET /notes/{id}/draft` を読み、読み終わるまで「変更を反映」は押せない。コメントがあるときと、押したときの読み直しで変わっていたときは、ページのコメントの一覧も読み直す。その読み直しで公開範囲が変わっていれば、選んだものを捨てて「ほかの画面で…変更されたため、変更を反映していません。…」を出す。押したときにも読み直し、件数か下書きの有無が変わっていれば、送らずに新しいものと「コメントか下書きが変わったため、変更を反映していません。…」を出す。押したときに読めなければ、送らずに「コメントと下書きを確認できなかったため、変更を反映していません。…」を出し、もう一度押すと送る。選んだときに読めなければ `alert` と `button "再読み込み"` を出し、反映はできる。元の公開範囲へ戻ると、選んでいた読める人も戻り、ボタンは消える。キャンセルか再読み込みで元のまま。「変更を反映」で `PUT /notes/{id}/visibility` を 1 回送り、`status` に「非公開にしました。あなたと管理者だけが読めます。」か「公開にしました。ログインした人は全員読めます。」、印の「非公開」も合わせて変わる。まだ公開していないノートを持ち主が開いたときも出て、反映する前は「反映すると、公開先が「公開」になります。ノートは未公開のままです。」、反映すると `status` は「公開先を「公開」に設定しました。ノートはまだ未公開です。」になる（読めるようになるとも、なったとも書かない）。持ち主でない人には出ない。
- `web-readers`: 「指定した人だけ」を選ぶと、同じ欄に `region "指定読者"` が出る。`combobox "読める人を追加"` に名前かユーザー名を打つと候補の `option` が出て、選ぶと `list` に「<表示名> @<ユーザー名>」が足され、欄は空に戻る。`button "<表示名>さんを外す"` で候補から選んだ人を一覧から外すと、フォーカスは次の人の ×（末尾なら前の人の ×、誰も残らなければ追加欄）に移る。持ち主が初めて公開するときの「公開設定へ」にも同じ欄が出る。指定読者を変更しても、読む画面では「変更を反映」、公開の確認では確定を押すまでは保存されない。
  - 読む画面で指定読者を 1 人選び、`button "変更を反映"` を押す。「共同編集者」を開き、`combobox "共同編集者を追加"` で同じ人を選ぶ。共同編集者への追加はすぐに反映され、`region "公開先の内訳"` では「指定読者・共同編集者」の 1 人と数える。指定読者からだけ外すと、内訳に「共同編集者」として残り、読めなくなる人には出ない。「変更を反映」を押したあともその人は読める。
- `web-trash-move`: 同じ欄の `button "ゴミ箱に移す"`。確かめずに `DELETE /notes/{id}` を送り、`/trash` に移る（履歴を置き換えるので、ブラウザーの「戻る」はノートの前のページへ戻る）。ほかの画面で先に移していても `/trash` に移る。
- `web-trash-from-editor`: 書く画面（作ったあと）の本文の下にも `button "ゴミ箱に移す"`。1.5 秒たつ前に押すと、先に `PATCH /notes/{id}` で保存してから `DELETE` を送り、ゴミ箱のノートの `body` に押す直前の入力まで入っている。保存できなければ（`PATCH` を落とす）`DELETE` を送らず、`alert` に「保存できていない変更や添付があるため、ゴミ箱に移しませんでした」で、書く画面に残る。押してから `DELETE` が返るまで（route で止める）は、題・タグ・本文を打っても変わらず、「タグ」のボタンと「タグ「…」を外す」は押せない。`DELETE` が失敗すれば `alert` に「ゴミ箱に移せませんでした…」で、また打てる。
- `web-trash-list`: `/trash`（ヘッダーの `button "メニュー"` の `menuitem "ゴミ箱"`）に `heading "ゴミ箱"` と、ゴミ箱のノートの `list`。行ごとに題（空なら仮見出しと「無題」の印、仮見出しもなければ「無題」。リンクにしない）、「<日時> にゴミ箱へ移動」、「<日時> を過ぎると完全に削除」（日本時間）、`button "「<題>」を元に戻す"` と `button "「<題>」を完全に削除"`。390px の幅では、2 つのボタンは題と日時の下の左右の端に並ぶ。空なら「ゴミ箱は空です。」。ログインしていなければ `/login?next=%2Ftrash`。
- `web-trash-restore`: 「戻す」を押すと `POST /notes/{id}/restore` を送り、行が一覧から消えて、`status` に「「<題>」を元に戻しました」と読む画面への `link "<題>"`。完全に削除されていたら、行に `alert` で「完全に削除されたため、元に戻せません」。フォーカスは次の行の「戻す」に移る（最後の行なら前の行、なくなれば戻したノートのリンク）。
- `trash-purge-note`: `DELETE /trash/{id}` は画面のログインの持ち主だけが使え、204 で本文なし。ジョブ（`trash-purge`）と同じ行を消し、`outbox_events` に `note.purged`。`purge_after` を待たない。二度目・ゴミ箱にないノート・他人のノート（管理者でも）は 404 で何も変えない。ログインしていなければ 401、Bearer トークンは `notes:write` でも 403。
- `web-trash-purge`: 「完全に削除」を押すと `alertdialog "「<題>」を完全に削除しますか？"` が開き、`button "キャンセル"` にフォーカスがある。`button "完全に削除"` で `DELETE /trash/{id}` を送り、済むまでダイアログは開いたまま。行が一覧から消えて、`status` に「「<題>」を完全に削除しました」。フォーカスは次の行の「完全に削除」に移る（最後の行なら前の行、なくなれば `status` の知らせ）。送れなければ行に `alert` で「ノートを完全に削除できませんでした。…」、ほかの画面で先に戻すか消していたら「このノートはもうゴミ箱にありません（…）。…」が出て、行は残る。WebMCP の `snapshot` には、ボタンもダイアログも出ない（`data-agent-hidden`）。
- `trash-purge`: `notes.purge-trash` のジョブが、`purge_after` を過ぎたゴミ箱のノートの `notes`・`note_revisions`・`note_tags`・自分から出る `note_links` とほかのノートから入ってくる `note_links` を消す。`note_changes` は残す。消した件数を `ゴミ箱のノートを {purged} 件、完全に消した` と記録する（0 件でも）。消す直前に戻されたノートは消さない。

## How to get to it (user POV)

- AI エージェントやスクリプトが REST の `/api/v1` を Bearer トークン付きで呼ぶ。
- ログインのセッションの Cookie でも同じ API を使える（[auth.md](./auth.md)）。
- 画面の読む画面（`/notes/<id>`）の持ち主だけの欄（公開範囲と「ゴミ箱に移す」）、書く画面の本文の下の「ゴミ箱に移す」と、ヘッダーのメニューの「ゴミ箱」から行く `/trash`。
- MCP のツールはない。
- 完全に消すのは、画面の `/trash` の「完全に削除」（ログインのセッションの Cookie で `DELETE /trash/{id}` を呼んでもよい）と、ジョブ処理の定期実行。

## Driving it with verify.sh

Preconditions:

- `$V doctor` がすべて `ok`（ジョブ処理が `notes.purge-trash` を含む 5 つの定期実行を登録している）。
- `A=$($V token alice notes:write)`、`B=$($V token bob notes:write)`、`API=http://localhost:18787/api/v1`。
- 配るのを待つときは、`$V sql "select count(*) from outbox_events where dispatched_at is null"` が 0 になるまで待つ（1 秒おき）。

- **用意。** alice で `{"title":"ゴミ箱の検証 手順","tags":["ゴミ箱検証"],"markdown":"障害対応の手順。ゴミ箱の検証用。"}` を `POST /notes` で作って公開する（`-H 'content-type: application/json' -H 'if-match: 0' -d '{}'`、200）。リンク元として `{"title":"リンク元","markdown":"[[ゴミ箱の検証 手順]] を見る"}` も作って公開する。配るのを待つと、bob の `GET /notes` と `GET /search?q=%E3%82%B4%E3%83%9F%E7%AE%B1%E3%81%AE%E6%A4%9C%E8%A8%BC`（`q=ゴミ箱の検証`）に両方が出て、`search_documents` に `public` の行。
- **非公開にする。** `$V capture trash-visibility-private -X PUT -H "authorization: Bearer $A" -H 'content-type: application/json' -d '{"visibility":"private","publishedRevision":1}' "$API/notes/<id>/visibility"`。200 で `visibility: "private"`、`version: 0`、`publishedRevision: 1` のまま。`$V sql "select visibility, version, deleted_at from notes where id = '<id>'"` が `private | 0 |`。bob の `GET /notes/<id>` は 404、一覧から消え、検索からも配る前に消える。配ったあと、`outbox_events` の `note.visibility_changed` が `dispatched_at` 付きで、`search_documents` の行が `private`。alice の検索には出る。
- **公開に戻す。** `{"visibility":"public","publishedRevision":1}` で 200。配ったあと bob の検索に戻る。
- **ゴミ箱に移す。** `$V capture trash-delete -X DELETE -H "authorization: Bearer $A" "$API/notes/<id>"`。204 で本文なし。`$V sql "select deleted_at, purge_after - deleted_at as retention from notes where id = '<id>'"` の `retention` が `30 days`。alice の `GET /notes/<id>` と `/draft` は 404、二度目の DELETE も 404。bob が alice の公開ノート（リンク元）を DELETE すると 403。
- **ゴミ箱の一覧。** `$V capture trash-list -H "authorization: Bearer $A" "$API/trash"`。200 で `notes` に 1 件、`purgeAfter` が `deletedAt` の 30 日後。bob の `GET /trash` は `{"notes":[]}`。配ったあと、`search_documents` にこのノートの行がなく、alice の検索にも出ない。
- **戻す。** bob の `POST /notes/<id>/restore`（`-H 'content-type: application/json' -d '{}'`）は 404。alice なら 200 で `visibility: "public"`、`publishedRevision: 1`。alice の `GET /trash` は空。配ったあと、`search_documents` に `public` の行が戻り、bob の `GET /notes/<id>` が 200（`revision: 1`）。
- **完全に消す。** もう一度 DELETE し、消さない比べ役として別のノートも作って DELETE する。`$V sql "update notes set purge_after = now() - interval '1 minute' where id = '<id>'"` で予定を過去にする。消す前に `notes`・`note_revisions`・`note_tags`・リンク元からの `note_links` の数を控える（上の手順なら、どれも 1）。毎時 0 分を待たずに、`apps/worker` で `DATABASE_URL=postgres://knowledge:knowledge@localhost:15432/knowledge node -e "import('pg-boss').then(async ({ PgBoss }) => { const b = new PgBoss(process.env.DATABASE_URL); await b.start(); await b.send('notes.purge-trash', {}); await b.stop(); })"` でジョブを入れる。数秒で `pgboss.job` の `notes.purge-trash` が `completed` になり、`grep '完全に消した' .verify/run/worker.log` に `"purged":1`。消したあと、4 つの数がすべて 0、`$V sql "select count(*) from note_links where source_note_id = '<リンク元の id>'"` が 0（消したノートを指す行も消える）。alice の `GET /trash` には比べ役だけが残り、`GET /notes/<id>` は 404、リンク元は 200 で読める。
- **待たずに完全に消す。** 比べ役に、alice のトークンの `$V capture trash-purge-token -X DELETE -H "authorization: Bearer $A" "$API/trash/<比べ役の id>"` は 403、ログインした bob の Cookie（[auth.md](./auth.md)）では 404 で、`GET /trash` に残る。alice の Cookie なら 204 で、二度目は 404。`$V sql "select count(*) from notes where id = '<比べ役の id>'"` が 0、`outbox_events` に `note.purged`。
- **画面。** playwright で `/login?next=%2Fnotes%2Fnew` から alice でログインし、書く画面で題と本文を打って「保存済み」を待ち、`button "公開設定へ"` から `button "全員に公開"`（[web-notes.md](./web-notes.md)）。`/notes/<id>` の読む画面を開くと、`group "公開範囲"` の `radio "公開"` が `checked`。別のブラウザーのコンテキストで bob としてトップを開くと「すべての更新」にこのノートがある。alice で `radio "非公開"` を選んで `button "変更を反映"` を押すと `status` に「非公開にしました…」、印に「非公開」、`$V sql "select visibility, version from notes where id = '<id>'"` が `private` で `version` は変わらない。bob のトップを開き直すとこのノートがなく、`/notes/<id>` は 404 の画面。`radio "公開"` に戻して反映すると bob のトップに戻る。`button "ゴミ箱に移す"` を押すと `/trash` に移り、`button "「<題>」を元に戻す"` の行がある。`deleted_at` が入る。押すと行が消えて `status` に「「<題>」を元に戻しました」、`deleted_at` が空。`link "<題>"` で読む画面が開く。どちらのコンソールにもエラーはない。スクリーンショットは `web-trash-<小機能>.png`。
- **画面の端。** alice のトークンで作っただけのノートを alice の画面で開くと「未公開」の印の下に同じ欄があり、`radio "非公開"` を選んで反映すると `visibility` が `private` になる。読む画面を開いたまま、トークンでそのノートを `DELETE` してから `button "ゴミ箱に移す"` を押すと、`/trash` に移ってそのノートがある。`/trash` を開いたまま、ほかのタブの「完全に削除」で 1 件を消してから、その行の「戻す」を押すと、行に `alert` で「完全に削除されたため、元に戻せません」が出て行は残る。ログインしていないブラウザーで `/trash` を開くと `/login?next=%2Ftrash`。
- **後片付け。** `$V down` してから `$V up` し直す。

## Gotchas

- `DELETE` は CSRF の検査を受けない（本文も Content-Type もなく、フォームからは送れないため）。`POST .../restore` は `publish` と同じく `-H 'content-type: application/json' -d '{}'` が要り、本文のない POST は 403。
- 戻したノートと公開に戻したノートは、配るまで検索に出ない（非公開にしたノートとゴミ箱のノートは、配る前からノートのいまの状態で結果から落とす）。
- 公開範囲の変更とゴミ箱への出し入れは `note_changes` に書かない（`/changes` ができたときに足す）。`updated_at` も変わらないので、一覧の並びは変わらない。
- `capture` の `request.txt` にはトークンの値がそのまま残る。
- 画面の「戻す」は、契約のクライアントで空の JSON（`{}`）を `Content-Type: application/json` 付きで送る（契約の `restore` の入力を `params` と `body` に分けている）。本文のない `POST` は CSRF の確かめで 403 になる。
- 上の「画面の端」の 2 つ（先に移したノートの `DELETE`、消したノートの `restore`）は 404 なので、ブラウザーのコンソールに `Failed to load resource` が 1 つずつ出る。想定どおり。
- Next.js は直前に開いたページを隠して残すので、`/trash` に移ったあとも `main` が 2 つある。playwright では `getByRole` か `locator('main:visible')` で探す。
- 完全に消したノートの `feed_items` は残る（`GET /feed` は読めないノートを返さないので出ない）。
- リンク元の HTML の `/notes/<id>` へのリンクは、完全に消したあとは 404 になる。リンク元を公開し直すと、見つからないリンク（`/notes/new?title=`）になる。
- `purge_after` を SQL で過去にしても、ジョブは毎時 0 分（UTC）まで動かない。待たないなら上の `send` でジョブを入れる。
