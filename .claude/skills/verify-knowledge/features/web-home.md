# 画面のトップ

画面（`apps/web`）のトップページ。題（読み上げだけに出す）と人気のタグ（[tags.md](./tags.md)）の下で、`navigation "一覧の切り替え"` の「すべての更新」（初め）・「未読」・「フィード」・「フォロー中」を切り替え、一度に 1 つの一覧だけを出す（一覧と URL の対応は `apps/web/lib/home-lists.ts` の表）。一覧の上にはその一覧の説明を 1 行添える。「すべての更新」は、読めるノート（公開ノートと自分の非公開ノート）を公開した日時の新しい順に 20 件ずつ並べ、フィードに流れない短いメモや小さな直しもここに出る。続きがあれば「次の更新を表示」で `/?cursor=<nextCursor>` に移る（中身は `GET /notes?state=published`。[notes.md](./notes.md)）。「未読」（`/?list=unread`）は、そのうち自分がまだ画面で読んでいない、ほかの人のノートだけ（`unread=only`。続きは `/?list=unread&unread=<nextCursor>`）。「フィード」（`/?list=feed`）は、フィードに流れた公開（新規と更新）をフィードに届いた新しい順に 20 件ずつ並べ（前回の確認位置の線と「ここまで確認」を出す。[feed.md](./feed.md) の `web-feed-check`。同じノートの掲載はページの中で 1 枚にまとめ、時系列に戻せる。`web-feed-group`）、続きは `/?list=feed&feed=<nextCursor>`（中身は `GET /feed`。[feed.md](./feed.md)）。出している一覧だけを取り、もう一方の API は呼ばない。各ノートは題（読む画面へのリンク。空なら「無題」）、書いた人（無効なら「退職者」）、更新日時（日本時間）、非公開なら「非公開」、AI 生成の印（[web-notes.md](./web-notes.md) の `web-notes-ai-generated`）があれば「AI」、タグ。フィードの項目は、日時が公開日時で、「新規」か「更新」の印が付く。一覧はログインが要り、ログインしていなければ `/login?next=%2F` に移る。すべてのページの上のヘッダーに、トップへ戻る `knowledge` のリンク、`button "メニュー"`（最近の下書き（[drafts.md](./drafts.md)）・自分のノート・マイページ・ブックマーク・本・タグ・ゴミ箱・API トークン・ログアウト）、新しいノートを書くページへの `link "書く"`（`/notes/new`）、名前の隣に記事・タグ・人を探して直接開く `button "検索"`（Ctrl+K・Command+K でも開く）がある。トップには検索の入力欄を別に置かず、ヘッダーの検索を使う。並べるものがないときは、点線の枠の中に案内の文（空の状態）を出す。

## Sub-features

- `web-home-render`: `/` に見出し `knowledge`（読み上げだけ）、ヘッダーの `button "検索"`（`main` には `search` も `searchbox` もない）、ヘッダーの「書く」のリンク（`/notes/new`。その先は [web-notes.md](./web-notes.md)）と `button "メニュー"` の中の「タグ」の `menuitem`（`/tags`。その先は [tags.md](./tags.md)）、`navigation "一覧の切り替え"` に `link "すべての更新"`（`/url: /`）・`link "未読"`（`/url: /?list=unread`）・`link "フィード"`（`/url: /?list=feed`）・`link "フォロー中"`（`/url: /?list=following`）、その下に見出し「すべての更新」（読み上げだけ）の `region` と説明の 1 行（読み上げだけ。切り替えのリンクの `title` にも同じ文）。
- `web-home-sections`: `navigation "ノートと本の切り替え"` が `/` と `/books` の `main` の先頭に、同じ位置で出る（幅 1280・390・320）。いまの方に `aria-current="page"` と下線。`link "本"` で `/books`、`link "ノート"` で `/` に移る。本のページ（`/books/<id>`）には出ない。
- `web-home-welcome`: 「このサイトについて」をまだ開いていない人にだけ、切り替えの下に `region "はじめての方へ"` が出る。`link "このサイトについて読む"` で `/about` を開くか、`button "「はじめての方へ」を閉じる"` で消え、ブラウザーで戻っても、読み直しても、同じ人のほかの端末でも出ない（`GET /me` の `siteGuideSeen`）。記録（`PATCH /me`）に失敗したら、読み直すとまた出る。確かめ直すには `$V sql "update users set site_guide_seen = false"`。
- `web-home-tabs`: 出している一覧のリンクに `aria-current="page"` と濃い塗り。「フィード」を押すと URL が `/?list=feed` になり、`region "フィード"` と説明の 1 行（読み上げだけ）だけが出る（「すべての更新」の `region` はない）。「フォロー中」は `/?list=following`（中身は [follows.md](./follows.md) の `web-follows-home`）。同じノートが複数の一覧に載っても、1 画面には 1 度だけ。Tab でヘッダーの次に「ノート」→「本」→（「はじめての方へ」が出ていれば、閉じるボタン →「このサイトについて読む」→「使い方」）→ 人気のタグ → 「すべての更新」→「未読」→「フィード」→「フォロー中」→ 一覧のカードの順に移り、Enter で切り替わる。390px の幅でも 4 つが 1 行に収まる。
- `web-home-unread`: 「未読」の `region` の `list` に、ほかの人の公開ノートと、自分が選ばれた「指定した人だけ」のノートのうち、まだ読んでいないものを公開の新しい順に 20 件まで。開いて 5 秒見て（`POST /notes/<id>/views` が 204）からブラウザーで戻ると、一覧を 1 回だけ読み直し、読んだノートが消える。5 秒たつ前に戻る・記録が失敗する（`page.route` で `**/views` を `abort`）と残る。読んだノートは公開し直しても戻らない。自分のノートとミュートしたノートは出ない。すべて読むと「未読のノートはありません。ほかの人がノートを公開すると、ここに並びます。」。続きは `link "未読の続きを表示"`。既読の記録は [views.md](./views.md) の `views-read`。
- `web-home-list`: 「すべての更新」の `region` の `list` に、読めるノートを更新日時の新しい順に 20 件まで。フィードに流れない 99 文字の初めての公開や、小さな直しの公開し直しも、公開した時刻で先頭に来る。他人の非公開ノートは出ない。自分のまだ公開していないノートも出ない（「自分のノート」に並ぶ。[own-notes.md](./own-notes.md)）。公開されたノートがなければ「公開されたノートはまだありません。」と `link "ノートを書く"`。カードは左にノートの絵文字の札（`aria-hidden`。絵文字を付けていなければ 📝）、その右に題・書いた人・日時・印・タグ。
- `web-home-saved-searches`: 検索の結果のページで条件を保存していれば（[search.md](./search.md) の `web-search-saved`）、人気のタグの下、一覧の切り替えの上に `region "保存した検索"` と、保存した新しい順の `link`（名前。名前を付けた保存は `title` に条件から作った名前）。押すと `cursor` なしの `/search?…` の先頭のページ。保存がない・端末で残さない設定・ほかの人の保存しかないときは出さない（ほかの人の保存は端末から消す）。
- `web-home-feed`: 「フィード」の `region` の `list` に、フィードの項目を届いた新しい順に 20 件まで（項目の形と確かめ方は [feed.md](./feed.md) の `web-feed`）。一覧の上に「フィードに載る条件」の開閉（流す決まりと「すべての更新」への案内。最初のページで項目がなければ開いている。[feed.md](./feed.md) の `web-feed`）。ヘッダー（`banner`）に `link "書く"`（`/url: /notes/new`）と `button "メニュー"` で開く `menuitem "タグ"`（`/tags`）。
- `web-home-next`: 続きがあれば `region` の下に、すべての更新は `link "次の更新を表示"`（`/url: /?cursor=…`）、フィードは `link "フィードの続きを表示"`（`/url: /?list=feed&feed=…`）。続きの URL は出している一覧の位置だけを持つ。最後のページにはない。スクロールしても自動では続きを読まない。
- `web-home-end`: 続きのページ（`/?cursor=…`）が 0 件でその先もなければ（続きの位置を受け取ったあとにノートが読めなくなった）、「公開されたノートはまだありません。」ではなく `status`「これより前に更新されたノートはありません。」と `link "先頭に戻る"`（`/`）。フィードは「これより前にフィードに載ったノートはありません。」と `/?list=feed`。0 件でも続きがあるページは `status`「このページに表示できる項目はありません。「…」で続きを探せます。」と続きへのリンク（`apps/web/lib/list-page.ts`）。
- `web-home-return`: 行の題・書いた人・タグのリンクで移ってからブラウザーで戻ると、スクロールの位置はそのままで、押したリンクにフォーカスが戻る（`document.activeElement`）。ヘッダーの `knowledge` などリンクで開き直したトップでは、フォーカスを行に動かさず先頭から出す。
- `web-home-legacy-url`: 切り替えを入れる前の URL も続きを開く。`/?cursor=…` は「すべての更新」の続き、`/?feed=…` は「フィード」の続き。両方ある `/?feed=…&cursor=…` は「すべての更新」の `cursor` の位置を出し、`link "フィード"` は `/?list=feed&feed=…` でフィードの位置から続ける（位置を混ぜない）。
- `web-home-retry`: 出している一覧の API が失敗したら（5xx・届かない）、一覧の場所に `alert`「すべての更新を読み込めませんでした。」（フィードなら「フィードを読み込めませんでした。」）と `button "再読み込み"`。ヘッダーの検索・人気のタグ・切り替えは残り、もう一方の一覧に切り替えられる。押すとページを描き直し、API が戻っていれば一覧が出る。続きの位置から読んでいたとき（壊れた位置の `/?cursor=garbage`・`/?list=feed&feed=abc` は API が 400）は、案内に `link "先頭から読み込む"`（その一覧の先頭の `/` か `/?list=feed`）も出る。先頭を読んでいるときは出さない。
- `web-home-login-redirect`: ログインしていなければ `/login?next=%2F` に移り、ログインするとトップに戻る。
- `web-home-header`: どのページにも、上に `/` へのリンク `knowledge` がある。
- `web-home-header-align`: 読む画面（`/notes/<id>`）で、ロゴの青い印の左端と記事の白い面の左端が同じ位置（幅 1920・1440・1280・1100）。`link "書く"` がヘッダーの右端で、1280 以上では目次の右端とそろう。ヘッダーの幅はどの画面でも同じで、`/me/notes` の中身も同じ左端から始まる。
- `web-home-meta`: ページの題が `knowledge`、言語が `ja`。
- `web-header-search-open`: ヘッダーの `button "検索"`（`aria-keyshortcuts="Control+K"`。広い画面では入力欄に見え、1280px 以上で `Ctrl+K` の印、狭い画面では虫眼鏡だけ）を押すか、入力欄の外で Ctrl+K（Apple の機器では Command+K）を押すと `dialog "検索"` が開き、`combobox "ノート・タグ・人を検索"` にフォーカスが入る。Esc は入力を消し、もう一度で閉じる。`button "閉じる"` でも閉じる。閉じると開く前にフォーカスのあった所（Ctrl+K なら押したときの所、ボタンならボタン）へ戻る。コメントの `textbox "コメント"` と書く画面の `textbox "本文"` の中の Ctrl+K では開かない（本文では Ctrl+K がリンクを入れる）。
- `web-header-search-suggest`: 入力が止まって 0.2 秒たつと、`listbox` の先頭に `option "「<入力>」をすべてのノートから検索"`、その下に `group "ノート"`（`GET /search` の `match=partial`。9 語以上なら連続一致。`option "<題> <書いた人>"`、読む画面へ）・`group "自分の下書き"`（[drafts.md](./drafts.md)）・`group "タグ"`（`GET /tags` を画面で絞る。先頭の `#` は外し、`#` だけなら出さない。`option "<タグ> <数> 件"`、`/tags/<タグ>` へ）・`group "人"`（`GET /authors`。`option "<表示名> @<ユーザー名> <数> 件"`、`/users/<ユーザー名>` へ）を 5 件ずつ。0 件の群は出さない。識別子の語があれば（API の `hasIdentifierTerms`。`ERR_42 復旧` のようにほかの語と一緒でも）`match=all` でも読み（埋め込みは作らない。偽の TEI の `.verify/run/tei.log` に入力中の行が増えない）、識別子全体が一致した記事を `group "ノート"`、`match=partial` だけで一致した記事（`ERR_42` に対する `ERR_420`）を `group "番号が異なるノート"` に分け（`match=all` の `nextCursor` があれば、番号が一致する記事を読み切れていないので分けない）、どちらも題の下に抜粋（語に `mark`）を添える。`status` に「ノート N 件、番号が異なるノート N 件、タグ N 件、人 N 件」（番号が異なるノートは出したときだけ）。↑↓で選んで Enter、指で押しても開き、ダイアログは閉じる。候補を選ばずに Enter で `/search?q=<入力>&match=hybrid`（おすすめ。記事の候補は打つたびに読むので `match=partial` のまま）。日本語の変換中は候補を読まず（変換中の文字で `GET /search` を送らない）、変換を確かめる Enter では開かない。
- `web-header-search-write`: 候補が届くと、すべての記事からの検索のすぐ下に `option "「<入力>」を書く"`。押すか、下矢印で選んで Enter で `/notes/new?title=…` に移り、題に入力が入って、PC では本文にカーソルがある（打つまでノートは作らない）。同じ題の記事か自分の下書きが候補にあるときと、題の上限より長い入力では出ない。作ったばかりのノートの画面から続けて別の題で押しても、題と本文が新しくなる。書く画面の保存が失敗していれば移らず、右下に `alert`。
- `web-header-search-recent`: 何も入力していないとき、この端末で読んだノート（読む画面を 5 秒見ると残る読み位置。[web-notes.md](./web-notes.md)）を `group "最近読んだノート（この端末）"` に読んだ新しい順に 5 件。出す前に `GET /notes/{id}` で取り直し、読めなくなったノート（非公開にした・ゴミ箱）は出さず、その前に読んだノートで 5 件まで埋める。`/bookmarks` の「読んだ位置、フィードの確認位置、保存した検索をこの端末に記録しない」を選んだ端末では、読んでも `localStorage` の `knowledge:reading` を作らず、群を出さずに入力の案内だけを出す。その下に `option "今日のメモを開く（日本時間）"`（[own-notes.md](./own-notes.md) の `web-today-note`。最近読んだノートがなくても出る）。
- `web-header-search-failed`: 候補の API が読めなければ（playwright の `page.route` で `**/api/v1/search?**` と `**/api/v1/authors?**` を `abort`）、群の代わりに「記事の候補を読み込めませんでした。上の「すべてのノートから検索」は使えます。」（人も同じ）。読めたタグの候補は出し、Enter で `/search?q=…&match=all` の結果は開ける。
- `web-header-search-narrow`: 幅 390・640（1280 の 200%）・320 で、ヘッダーの 1 行に名前・虫眼鏡の `button "検索"`・通知のベル・`button "メニュー"`・`link "書く"` がこの順に画面の中に収まり、タップで開いた検索の入力欄と候補も画面の中に収まる。400px 未満（390・320）では名前は読み上げだけ（`link "knowledge"` の名前は残る）で、画面には印だけが出る。

## How to get to it (user POV)

- ブラウザーで画面の URL（検証では `http://localhost:13000/`）を開く。
- ほかのページの上の `knowledge` のリンク。
- ログインの画面で `next` がないか同じサイトのパスでないとき、ログインのあとに移る先。

## Driving it with verify.sh

Preconditions:

- `$V doctor` がすべて `ok`。
- `@example.com` のどのアドレスでもログインできる（[auth.md](./auth.md)。コードは Mailpit に届く）。ログインのあとの操作は、グローバルの playwright（Chromium）を node のスクリプトから使い、ARIA の役割と名前で探す（[web-notes.md](./web-notes.md) の前提と同じ）。
- 一覧に並べるノートは API で作る（[notes.md](./notes.md)）。`W=$($V token alice notes:write)` と `B=$($V token bob notes:write)` で、alice の公開・非公開、bob の公開・非公開を `POST /notes` で作る。続きへのリンクを見るには、alice から読めるノートが 21 件以上要る（`for i in $(seq 1 18); do curl -s -o /dev/null -X POST -H "authorization: Bearer $W" -H 'content-type: application/json' -d "{\"title\":\"まとめ $i\"}" http://localhost:18787/api/v1/notes; done`）。

- **ログインしていない。** `$V page web-home /`。ステータス 200 のまま、ブラウザーの中で `/login?next=%2F` に移り、`aria.txt` に `heading "ログイン" [level=1]`。`console.txt` は空。
- **ログインして開く。** playwright で `/login?next=%2F` を開き、alice でログインする。URL が `/` になり、`main` の ARIA に `heading "knowledge" [level=1]`、`navigation "一覧の切り替え"` の `link "すべての更新"`（`aria-current="page"`）と `link "フィード"`、その下に `region "すべての更新"` と `heading "すべての更新" [level=2]`。`link "フィード"` を押すと `region "フィード"`。トークンで作っただけ（公開していない）のノートはフィードに出ないので、開いた「フィードに載る条件」（流す決まりと `link "すべての更新"`、`/url: /`）と「フィードに載ったノートはまだありません。」。ヘッダー（`banner`）に `link "書く"`（`/url: /notes/new`）と `button "メニュー"` で開く `menuitem "タグ"`（`/tags`）。
- **一覧。** `region "すべての更新"` の最初の `list` の項目が 20 件で、更新の新しい順。各項目に題の `link`（`/url: /notes/<id>`）、表示名、`time`、AI 生成の印を付けたノートなら `AI`（`title` 属性が「AI が半分以上を書いたノート」）、自分の非公開なら `非公開`、タグがあれば `list "タグ"` に `link "<タグ>"`（`/url: /tags/<タグ>`）。まだ公開していない自分のノートはない。印を付けていないノートには、トークンで書いても `AI` がない。題のないノートは `link "無題"`。
- **次の更新を表示。** `region "すべての更新"` の `link "次の更新を表示"` を押すと URL が `/?cursor=…` になり、残りのノートが出る。1 ページ目と重ならず、最後のページに `link "次の更新を表示"` はない。
- **終わり・戻る・連打・応答順。** 続きのページが空になった終わりと「先頭に戻る」、行から開いて戻ったときのフォーカス、リンクで開き直したトップ、「次の更新を表示」の応答を遅らせてフィードに切り替えたときに前の一覧を出さないこと、自分のノートを非公開にして戻ったときの印。
- **他人の非公開。** bob でログインし直すと、2 ページを通して alice の非公開ノートが出ず、bob の非公開ノートに `非公開` が付く。
- **題のリンク。** 公開したノートのカードは、どこを押しても（題でない余白も）`/notes/<id>` の読む画面に、まだ公開していない自分のノートのカードは `/notes/<id>/edit` の書く画面に 1 回で移る。キーボードで題のリンクに移って Enter でも同じ。書いた人とタグのリンクは、それぞれ人のページとタグのノートの一覧へ（カードのリンクと入れ子にならない）。bob には alice の未公開のノートは並ばない。
- **見た目。** スクリーンショットに見出し・リンク・一覧が写っている。コンソールにエラーと警告がない。
- **ヘッダーの検索。** `web-header-search-*` を幅 1280 で、`web-header-search-narrow` を 390・640・320 のタッチの端末で確かめる。日本語の変換は CDP の `Input.imeSetComposition` で打ち、変換中の Enter は `keyCode` 229 の `rawKeyDown` で送る。
- **題と言語。** `curl -s http://localhost:13000/ | grep -o '<html lang="ja"\|<title>knowledge</title>'` で 2 つとも出る（ログインしていなくても、ページの外枠は返る）。

## Gotchas

- ログインへの移動は、ページを流し始めてから決まるので、HTTP のステータスは 200 のまま。移動はブラウザーの中で起きる（`curl` の本文には外枠と `NEXT_REDIRECT` が入る）。
- 切り替えのリンクで移ると、前の一覧の `main` が隠れたまま残る（Next.js が戻るために取っておく）。Playwright では `main:visible` の中で探す。
- 一覧の項目の中にタグの `list "タグ"` が入れ子になる。ノートの数を数えるときは、`region "すべての更新"` の最初の `list` の直下の項目だけを数える。
- 一覧は更新日時の新しい順なので、あとから作ったノートが先頭に来る。見たいノートが 2 ページ目にあることがある。
- ARIA のスナップショットの最後に出る `- alert` は Next.js のルートの通知領域（中身は空）。エラーではない。
- スクリーンショットの左下の丸い「N」は `next dev` の開発用の表示。本番にはない。
- 初回の表示は `next dev` がページを組み立てるので数秒かかる。`up` はトップの外枠が表示できるまで待っている。
- ヘッダーの `button "検索"` と、検索の結果・人・タグのページの検索欄の `button "検索"` は同じ名前。ヘッダーのものは `banner` の中で探す。
- 検索のダイアログの中身は開くたびに作り直すので、入力も候補も閉じると消える。最近読んだノートは開くたびに取り直す。
- 人の候補の `option` の名前に頭文字のアイコンの文字は入らないが、`textContent` には入る（「佐佐藤 美紀」）。名前で探す。
