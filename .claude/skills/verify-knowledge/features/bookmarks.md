# ブックマーク

読めるノートを本人だけのブックマークに残し、保存順か更新順に読み返す。`PUT` / `DELETE /notes/<id>/bookmark` で残す・外し、`GET /me/bookmarks` で一覧を読む。`GET /me/bookmarks/contains` で、一覧に並べたノートのどれを残しているかをまとめて読む。画面は検索の結果とトップ（すべての更新・フィード）のカード、読む画面の本文の横（広い画面では左の外、狭い画面では左下）と本文の下の「ブックマーク」と、ヘッダーのメニューの「ブックマーク」（`/bookmarks`）。

## Sub-features

- `bookmarks-toggle`: `PUT` は 200 `{"bookmarked":true}`、`DELETE` は 200 `{"bookmarked":false}`。何度送っても同じ。自分のノートもできる。`GET /notes/<id>` の `bookmarked` が本人の状態（持ち主には見えない）。
- `bookmarks-list`: `GET /me/bookmarks` は `{"items":[{"note":…,"bookmarkedAt":…}],"nextCursor":…}`。残した新しい順。`limit` と `cursor` で続き。壊れた `cursor` は 400。
- `bookmarks-visibility`: 非公開にされた他人のノートとゴミ箱のノートは一覧から除き、戻れば並ぶ。読めないノートへの `PUT` は 404。
- `bookmarks-auth`: トークンなしは 401。`PUT` / `DELETE` は `notes:write`、一覧は `notes:read`。
- `bookmarks-purge`: 完全に消したノートの行は `note.purged` の配信で消える。
- `bookmarks-contains`: `GET /me/bookmarks/contains?noteIds[]=<id>&noteIds[]=<id>` は `{"noteIds":[…]}`。送ったうち本人が残したものを送った順に返す。ほかの人のブックマーク・ない ID は返さない（持ち主が聞いても空）。`noteIds` なし・101 件以上は 400、認証なしは 401。`noteIds=<id>`（括弧なし）の 1 件は配列にならず 400 になるので、`noteIds[]=` か `noteIds[0]=` で送る。
- `web-bookmarks`: 読む画面の本文の横（`complementary "ノートの操作"`。読み進めても見えたまま）と本文の下に `button "ブックマーク <題> #<番号>"`（押すと `aria-pressed="true"` になり、アイコンが塗りつぶしになる。どちらで押しても両方そろう）。`/bookmarks` に残したノートが並び、空なら「ブックマークはまだありません。」。続きは `link "ブックマークの続きを表示"`、壊れた続きの位置（`/bookmarks?cursor=garbage`）は `alert`「ブックマークを読み込めませんでした。」と `link "先頭から読み込む"`（[web-home.md](./web-home.md) の `web-home-end` と同じ区別）。ヘッダーの `button "メニュー"` で開く `menuitem "ブックマーク"`。
- `web-bookmarks-cards`: 検索の結果とトップのすべての更新・フィードの公開したノートのカードの右下（タグの行）に `button "ブックマーク <題> #<番号>"`。まだ公開していない自分の下書きのカードには出ない。ボタンは題のリンクの中になく、Tab は題 → 書いた人 → タグ → ブックマーク → 次のカードの題。押すとその下に `status`「ブックマークしました（自分だけに見えます） 一覧を見る」（`link "一覧を見る"` は `/bookmarks`）、外すと「ブックマークを外しました。もう一度押すと元に戻せます。」。カードの初期の状態は、一覧ごとに画面のサーバーが `GET /me/bookmarks/contains` を 1 回だけ送って取る（検索は 1 回、トップは出している一覧の分の 1 回。カードごとの `GET /notes/<id>` はない）。
- `web-bookmarks-sync`: カードで残してから題を押すと読む画面の本文の横も下も押した状態（`aria-pressed="true"`）。横で外すと下も外れ、ブラウザーの「戻る」で出した前の検索のカード（描いたときは押した状態）も外れる。送っている間は同じノートのどのボタンも `disabled` で、続けて押しても `PUT` は 1 件。`/bookmarks` から開いたノートで外し、ブラウザーの戻るで戻ると、一覧を読み直してそのノートが消える。
- `web-bookmarks-remove`: `/bookmarks` のカードにも `button "ブックマーク <題> #<番号>"`（`aria-pressed="true"`）。押すと外れ、カードは残ってもう一度押せば付け直せる（この画面では `link "一覧を見る"` を出さない）。読み込み直すと消える。
- `web-reading-resume`: 読む画面を前面で 5 秒開いたあと、いま読んでいる節が変わるたびに `knowledge:reading` の `reads` に版と節を残す。次に開くと先頭のまま（`scrollY` 0）、本文の上の `[data-reading-resume]`（`region "続きから読む"`）に「前回の続き: 「<見出し>」」と `button "続きから読む"`。押したときだけ移ってフォーカスを見出しへ。節へのリンク・URL の `#` で来たときは出さない。公開し直されていれば「前回から更新あり」「前回読んだのはバージョン N…いま表示しているのはバージョン M です。」と `link "前回読んだバージョン N からの変更"`（`/notes/<id>/revisions/<M>?from=<N>`。[revisions.md](./revisions.md) の `web-revisions-compare`）・`link "変更履歴"`、前回の節は `button "バージョン M の「<見出し>」へ移動"`。同名の節が複数なら、節ごとに `button "バージョン M の「<見出し> (i/n)」へ移動　<節の冒頭>"` が並ぶ（本文がなければ冒頭は付かない）。自動では移らず、押した節へ移る。幅 390 では畳んだ目次が開く。`/settings` の `heading "この端末の記録"` に `switch "読んだ位置などを記録する"`（初めはオン。何を残すかは `button "この端末の記録の説明"` で出る。オフにすると `knowledge:reading` とフィードの確認位置の `knowledge:feed-check` と保存した検索の `knowledge:saved-searches` を消し `knowledge:reading-off` を残す。以後は残さず、フィードは確認位置を示さない（[feed.md](./feed.md) の `web-feed-check`）。検索の結果のページは保存できないと書く（[search.md](./search.md) の `web-search-saved`））と `button "読んだ位置の記録を削除"`（`reads` だけ空にする）・`button "フィードの確認位置を削除"`（`knowledge:feed-check` だけを消し、`status`「この端末のフィードの確認位置を削除しました。」）。目次・「続きから読む」・URL の `#` で移った本文の終わりの短い節（見出しが線まで上がらない）も、その節として残す（目次で強める項目と同じ）。ログアウトと、同じブラウザーで別の人がログインしたときに `knowledge:reading` が消え（ログアウトでは `knowledge:feed-check` も消える。別の人の読み位置を消すときに、いまの人のフィードの確認位置は消さない）、別のタブでログアウトしたあとは開いていた読む画面をスクロールしても作り直さない。
- `web-task-marks`: ほかの人が書いた、`- [ ]` のあるノートを開くと、本文の上に「自分用のチェック 0/N」（N は書いた人が済みにしていない項目の数）と「?」が出て、`checkbox "<項目の文>"` を押せる。押すと数が増え、`PATCH /notes/{id}/task-marks` が 200。開き直しても、別のブラウザーで同じ人が開いても付いたまま。ほかの人と持ち主の画面、ノートの本文・版・通知は変わらない。持ち主と共同編集者には出さず、`checkbox` は押せない。書いた人が項目の文を変えて公開し直すと、その項目だけが外れ、「ノートの更新で、1 件のチェックが外れました。」と `button "閉じる"` が出る（閉じると、次に開いても出ない）。通信を切って押すと元に戻り `alert` に「チェックを保存できませんでした。もう一度お試しください。」
- `bookmarks-search`: `GET /search?q=<語>&scope=bookmarks` は、自分（トークンなら持ち主）がブックマークしたノートの中だけを探す。ブックマークした順で 21 件目以降のノートも先頭のページに出る。非公開にされた他人のノートとゴミ箱のノートは、配る前も後も出ない（管理者のトークンでも）。`scope` が `all`・`bookmarks` でなければ 400、`scope` を変えて前の `cursor` を付けると 400。MCP の `search_notes` も `scope: "bookmarks"` で同じ。確かめ方は [search.md](./search.md)。
- `web-bookmarks-search`: `/bookmarks` の `heading "ブックマーク"` の下に `searchbox "ブックマークしたノートを検索"`。「保存が新しい順」と「更新が新しい順」のうち現在のリンクが `aria-current="page"`。更新順は `GET /notes?scope=bookmarks` で取得し、続きでも更新順を保つ。検索すると保存順からは `match=hybrid`、更新順からは `match=all&sort=updated` で、どちらも `target=withAttachments&scope=bookmarks` を付けて検索結果に移る。`heading "ブックマーク内の「<語>」の検索結果"`。結果の上の `group "対象"` に `link "すべてのノート"` と `link "ブックマーク内"`（選んでいる方が `aria-current="page"`）。押すと言葉・一致のしかた・絞り込み・並び順はそのままで範囲だけが替わり、もう一度押すと元の範囲に戻る（記事を開かない）。名前で検索して候補の「…が書いたブックマーク」を押すと、その人の保存済みノートだけが更新順に並ぶ。先頭で全件表示した検索結果が 1 件なら、外すと「残り 0 件」、同じボタンで戻すと「ノート 1 件」。書いた人もタグも指定せず言葉を空で送ると「ブックマークしたノートから検索する言葉を入力してください。…」と `link "ブックマークの一覧"`。
- `web-bookmarks-failure`: 押しても状態を変えずに `alert` を出す。通信が切れた・500 は「ブックマークできませんでした（外せませんでした）。通信状況を確認して、もう一度押してください。」、ログインが切れたら「ログインの有効期限が切れました。…」と `link "ログインし直す"`（`/login?next=<いまの画面>`）、開いている間に非公開・ゴミ箱にされたら「このノートは閲覧できなくなりました（…）。ページを再読み込みしてください。」。

## How to get to it (user POV)

- 読む画面（`/notes/<id>`）の「ブックマーク」と、ヘッダーのメニューの「ブックマーク」。
- Bearer トークンか画面のセッションで `PUT` / `DELETE /api/v1/notes/<id>/bookmark`、`GET /api/v1/me/bookmarks`。MCP では `list_bookmarks`・`mark_note`・`review_bookmark`。

## Driving it with verify.sh

Preconditions:

- `$V doctor` がすべて `ok`。`$V sql "select count(*) from bookmarks"` が `0`。
- `W=$($V token alice notes:write)` でノートを 2 つ作って公開し、`B=$($V token bob notes:write)`。

- **残す。** `$V capture bookmarks-put -X PUT -H "authorization: Bearer $B" http://localhost:18787/api/v1/notes/<id>/bookmark`。200 `{"bookmarked":true}`。`$V sql "select count(*) from bookmarks"` が 1。
- **一覧。** もう 1 つも残してから `$V capture bookmarks-list -H "authorization: Bearer $B" http://localhost:18787/api/v1/me/bookmarks`。後に残したものが先。`?limit=1` で `nextCursor` が付き、それを `cursor` に付けると残りの 1 件。
- **非公開。** alice が `PUT /notes/<id>/visibility`（`{"visibility":"private","publishedRevision":1}`）すると bob の一覧から消え、`public` に戻すと並ぶ。行は残ったまま。
- **ブックマーク内の検索。** bob が 21 件以上残してから、最初に残したノートの題の語で `$V capture bookmarks-search -H "authorization: Bearer $B" "http://localhost:18787/api/v1/search?q=<語>&scope=bookmarks"`。そのノートだけが返り、`scope` を外すと残していない同じ語のノートも返る。alice がそのノートを非公開にすると、bob の結果から消える。
- **画面。** bob（`bob@example.com` に届いたコード）でログインし、読む画面の `button "ブックマーク <題> #<番号>"` を押すと `aria-pressed="true"`。ヘッダーの `button "メニュー"` の `menuitem "ブックマーク"` から `/bookmarks` にそのノート。
- **まとめて読む。** `$V capture bookmarks-contains -H "authorization: Bearer $B" "http://localhost:18787/api/v1/me/bookmarks/contains?noteIds%5B%5D=<残したid>&noteIds%5B%5D=<残していないid>"`。残した方だけが返る。同じ ID を alice のトークンで聞くと `{"noteIds":[]}`。
- **カードと同期。** 画面のサーバーが送った `GET /me/bookmarks/contains` を数えるには、`verify.sh up` のあとに画面だけを止め、届いた要求を数えて API へ渡すだけの中継を 18788 番で動かして、画面を `API_URL=http://localhost:18788` で起動し直す（起動のコマンドは `verify.sh` の `start_bg web` と同じ。pid は `.verify/run/web.pid` に書けば `down` が止める）。二重送信は `bookmarks` を `ACCESS EXCLUSIVE` でロックして応答を止め、500 は表の名前を変えて起こす（終わったら戻す）。

## Gotchas

- 読み位置はブラウザーの localStorage にだけあり、DB の行は増えない。確かめるときは `page.evaluate(() => localStorage.getItem('knowledge:reading'))` で読む（`{userId, reads}`）。

- ブックマークは本人だけのもの。持ち主の `GET /notes/<id>` の `bookmarked` は持ち主自身の状態で、ほかの人が残したかは出ない。
- ヘッダーのリンクで `/bookmarks` へ移ると、前の画面の `main` が隠れたまま残る（Next.js が戻るために取っておく）。Playwright では `locator('main:visible')` で読む。
- 前の画面が残るので、ボタンの状態は描いたときの値だけでなく、タブの中で覚えた状態（`apps/web/lib/bookmark-states.ts`）からも出る。ほかのタブで変えた分は、読み込み直すまで出ない。
- カードの `li` を数えるときは、タグの `li` も拾わないよう `section > ul > li` で数える。読み込み中の形も `li` なので、一覧のリンクが出るのを待ってから読む。
- トップは一度に 1 つの一覧だけを出す。フィードのカードは `/?list=feed` で探す。
