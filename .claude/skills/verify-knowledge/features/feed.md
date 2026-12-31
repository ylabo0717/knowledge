# フィード

「公開する」を押したときに、まとまった差分があればフィードに流す。流すのは、初めての公開で本文が 100 文字以上のもの（新規、`kind: "new"`）と、前に公開した版からの追加（行ごとに比べ、足した行と書き換えた行を行全体で数える）が 200 文字以上か 20% 以上の公開（更新、`kind: "update"`）で、更新は、そのノートを前に流してから（初めての公開で流したときも含む）24 時間は流さない（初めての公開は間隔を問わない）。文字数は空白を除いて数える。公開中の版をまだほかの人に見せていないノートを公開ノートにしたときも、前に見せた版と比べて同じ文字数の決まりで流す（間隔は問わない）。流すかと種類は公開と公開範囲の変更のときに決めて、アウトボックスの `note.published`（`feed`・`authorType`・`shared`・`at`）か `note.visibility_changed`（`feed`）に載せ、ジョブ処理がイベントを配るときに `feed_items` に 1 行書き、届いた順の番号（`seq`）を付ける（数秒ほどかかる。[worker-queues.md](./worker-queues.md)）。`GET /api/v1/feed` は、その項目をフィードに届いた新しい順（`seq` の大きい順。公開日時の順とは限らない）に、一覧（`GET /notes`）と同じ形のノートの見出し（`note`。いまの状態）・種類（`kind`）・公開した版を書いた人の種類（`authorType`。AI なら `agent`）・公開日時（`at`。公開ノートに変えて流した項目は、変えた日時）・届いた順の番号（`seq`）で返す。返すのは一覧と同じく公開ノートと自分の非公開ノートで、ゴミ箱のノートと、管理者のトークンでも他人の非公開ノートは返さない。画面ではトップの「フィード」（`/?list=feed`。初めに出す「すべての更新」と切り替える）に並べ（[web-home.md](./web-home.md)）、この端末に残した前回の確認位置（`localStorage` の `knowledge:feed-check`）との境目に線を引き、「ここまで確認」とその取り消しを出す。通知はまだない。

## Sub-features

- `feed-rules`: 初めての公開は 100 文字以上で `new`、99 文字では流さない。2 回目からは前に公開した版からの追加が 200 文字以上か 20% 以上で `update`（240 文字の 1 行の 1 字を直すと行全体の 240 文字を数えて流れ、同じ内容を 40 文字ずつ 6 行にした同じ修正は流れない）。新規でも更新でも、流してから 24 時間以内の更新は流さない。
- `feed-event`: 公開すると `outbox_events` の `note.published` の `payload` に `feed`（`new` / `update` / `null`）、`authorType`（公開した版を書いた人の種類）、`at`（公開した時刻の ISO 8601）が入る。`note_revisions.feed_worthy` と `notes.last_feed_at` は流したときだけ書く。
- `feed-items`: 配ると `feed_items` に、流した公開ごとに 1 行（`revision_id` が主キー、`seq`（届いた順の連番、一意）・`note_id`・`kind`・`author_type`・`shared`（公開ノートの項目として流したか）・`at`）。配り直しても増えず、`seq` も変わらない。公開ノートにする前に流した版を、公開ノートにして流し直すと、同じ行の `kind`・`at`・`shared` と `seq` が新しくなり、先頭に出る。マイグレーション 0036 より前の行には、それまでの並び（`at`、同じなら `revision_id`）の順に `seq` が振られている。
- `feed-api`: `GET /feed` の形（`{"items":[{"note":{…},"kind":…,"revision":…,"publishedRevision":…,"excerpt":…,"authorType":…,"firstPost":…,"at":…,"seq":…}],"nextCursor":…}`、`note` は `GET /notes` の同じノートと同じ）・並び（`seq` の大きい順）・ページ送り（`limit` 1〜100、既定 20、`nextCursor` を `cursor` に付ける。形の正しくない `cursor` と、並びを変える前の形（`at` と `revisionId`）の `cursor` は 400）。
- `feed-order`: 同じ時刻の公開も別の `seq`。公開日時が前の公開があとから届く（公開の処理が重なった・配信が遅れた）と、先に届いた項目より上に並び、`seq` も大きい。読んだ `nextCursor` のあとに届いた項目は、その続きには混ざらず先頭に出る。
- `feed-revision`: 項目ごとに公開した版の番号（`revision`）と、ノートのいまの公開中の版の番号（`publishedRevision`）。本文の書き出し（`excerpt`。内部リンクの下見と同じ、公開したときに `note_revisions.excerpt` に保存した平文）は、`revision` と `publishedRevision` が同じ項目にだけ付き、そのあと公開し直したノートの前の項目は `null`（前の版の書き出しも付けない）。下書きを書き換えても変わらない。書き出しの列を足す前（マイグレーション 0035 より前）に公開した版も `null`。
- `web-feed-card`: フィードのカードの印の行に「バージョン N」、前の版の項目は「バージョン N（開くと最新のバージョン M）」。いまの版の項目だけ、題と印の下に書き出し（2 行まで）。同じノートの新規と更新が並んでも、どちらの版か見分けられる。書いた人のリンク（`/users/<handle>`）・タグ（`/tags/<タグ>`）・`button "ブックマーク <題> #<番号>"` は、カードに広げた題のリンク（`/notes/<id>`）と別に押せ、ブックマークを押しても移らない。
- `feed-author`: トークン（AI）で書いた版の公開は `authorType: "agent"`、画面のログインで書いた版の公開は `human`。押した人ではなく、公開した版を書いた人で決まる。
- `feed-visibility`: 公開ノートと自分の非公開ノートだけ。他人の非公開ノートは管理者のトークンでも出ない。項目のあとで非公開にしたりゴミ箱に移したりしたノートも、読めない人には出ない。非公開のうちに流れた項目（`shared` が偽）は、公開ノートにしても、流し直すまで持ち主にだけ出る。
- `feed-first-post`: 書いた人が初めてほかの人に見せたノートの公開は `firstPost: true` で、画面の印は「新規」の代わりに「はじめての投稿」。2 つ目のノート・更新・非公開ノートは `false`。先に 100 文字未満のノートを公開した人の、次の長いノートも `false`（短いノートも見せたノートに数える）。公開ノートに変えて流した項目も `false`。値は `feed_items.first_post` に残り、あとの公開で変わらない。
- `feed-auth`: トークンなしは 401（`www-authenticate: Bearer`）、スコープのないトークンは 403、`notes:read` で読める。
- `web-feed-revision`: 初回掲載後に改題し、続けて再改訂する。フィードでは、履歴から読める掲載だけ当時と現在のタイトルを分ける。履歴が取れなければ旧版の題とリンクは出ない。フォロー中は初回公開と改訂を区別し、どちらの一覧の変更点も表示した版の差分を開く。
- `web-feed`: トップの `link "フィード"`（`/?list=feed`）を押すと `region "フィード"` と `heading "フィード" [level=2]`（読み上げだけ）と説明の 1 行（読み上げだけ。「まとまった分量で公開された新しいノートと、大きく更新されたノートを新しい順に表示します。」）。その下に `group`（`details`）の「フィードに載る条件」と `list` の項目（トップの一覧と同じ形）。各項目に「新規」か「更新」（`kind` が `update`。印だけを「更新」と呼ぶ）、日時は公開日時、ノートにいま AI 生成の印があれば `AI`（`title` が「AI が半分以上を書いたノート」。トークンが書いた版の掲載でも、印を外して公開し直すと消える）。続きがあれば `link "フィードの続きを表示"`（`/url: /?list=feed&feed=…`）。「フィードに載る条件」は、最初のページ（`feed=` なし）で項目がなければ開いていて、それ以外は閉じている（AI 生成を除いて 0 件のときも閉じている）。開くと、流す決まり（契約の `FEED_RULES` の値。新規は初めての公開で 100 文字以上、更新は前に公開した版から足した行と書き換えた行の文字数が 200 文字以上か 20% 以上、書き換えた行は行全体を数えるので長い 1 行の一部を直しただけでも流れうること、流れたノートはそのあと 24 時間は更新しても流れないこと、公開範囲を「公開」に変えたときも当てはまれば載ること、空白と改行を除いて数えること）と、公開したノートは流れなかったものも含めてすべて「すべての更新」に並ぶこと（`link "すべての更新"`、`/url: /`。AI 生成を除いていれば `/?aiGenerated=hide`）。公開すれば流れるとも、小さな修正が届くとも書かない。最初のページで項目がなければ、その下に「フィードに載ったノートはまだありません。」。「フィードの続きを表示」で進んだ先が空で続きもなければ、閉じた条件の下に `status`「これより前にフィードに載ったノートはありません。」と `link "先頭に戻る"`（`/url: /?list=feed`）。
- `web-feed-check`: AI 生成を除いていない先頭のページ（`feed=` なし）で項目があれば、「フィードに載る条件」の下に前回の確認からの状態と `button "ここまで確認"`。初回（`knowledge:feed-check` がない）は「この端末には、まだフィードを確認した記録がありません。」と案内だけで、線も新しい更新も出さない。押すと `status`「一覧の先頭までを確認済みにしました。」と `button "取り消す"`、`knowledge:feed-check` に `{"userId":…,"seq":<並べた先頭の seq>}` だけを残す（題・ノートの ID は残さない。`note_views` も `knowledge:reading` も増えない）。取り消すと前の値に戻る（初めてなら消える）。次に開くと、前回の確認より後に届いた項目と確認済みの項目のあいだのすきまに「ここから下は確認済み」の線（行の位置は変えない）と「前回の確認のあとに、新しい更新があります。」（件数は出さない）、なければ「…ありません。」でボタンも出さない。同時刻の公開と、確認後に遅れて届いた公開日時の前の公開は線の上（新しい側）。確認した項目が非公開になっても、題を出さずに新しい側と確認済みの側のあいだに線を引く。続きのページは先頭から確認済みなら上に線を引き、ボタンは出さない。前に開いた別のタブで押すと「この一覧の先頭までは確認済みです。」（境目を戻さない）、確認したあとに別のタブで確認位置が変わったタブで取り消すと「ほかのタブで確認位置が変わったため、取り消しませんでした。」。`/settings` の端末で残さない設定では「この端末に記録しない設定のため、前回の確認位置は表示されません。」と `link "この端末の記録"`（[bookmarks.md](./bookmarks.md) の `web-reading-resume`）。ほかの人のセッションに替わると前の人の確認位置を出さずに消し、ログアウトでも消える。
- `web-feed-group`: 1 ページの中で同じノートの掲載を、いちばん新しく届いた掲載の位置の 1 枚にまとめ、ほかのカードを上へ詰める（`apps/web/lib/feed-rows.ts`）。カードの種類の印・書き出しはその掲載のもの（前の版なら書き出しなし、「バージョン N（開くと最新のバージョン M）」）。`group`（`details`）の「このページの更新 N 件」を開くと `list "更新の履歴（新しい順）"` に掲載ごとの `time`・`新規`/`更新`・版・`AI`（どの掲載も、ノートのいまの AI 生成の印）。版の番号は読める版だけ `link "バージョン N"`（`/url: /notes/<id>/revisions/N`）で、見せていない版（非公開のうちに流れた版）の掲載は、ほかの人には並ばない（持ち主には並び、リンクも付く）。題はいまの版の読む画面。流れていない版（作業版・間隔の中の公開）の番号と数は出さない。前回の確認位置の線をまたがず（線の下は「このページの確認済みの掲載 N 件」、上は「このページの確認より後の掲載 N 件」。線で分けて 1 件になったカードにも付け、確認位置を読む前と後で線より上のカードの高さと位置が変わらない）、続きのページの掲載ともまとめない。同じノートが 2 回以上並ぶページにだけ、一覧の上に説明と `button "まとめずに時系列で表示"`。押すと取り直さずに届いた順にすべて並べ、Cookie `knowledge-feed-view=timeline`（`Path=/`、1 年）を残す。読み込み直してもサーバーの描画から時系列。`button "同じノートをまとめる"` で戻し、Cookie を消す。

## How to get to it (user POV)

- Bearer トークン（`notes:read` 以上）か、画面のログインのセッションで `GET /api/v1/feed`。MCP では `list_feed`。
- 画面のトップ（`/`）の `link "フィード"`（`/?list=feed`）。

## Driving it with verify.sh

Preconditions:

- `$V doctor` がすべて `ok`。`$V sql "select count(*) from notes"` が `0`。
- `W=$($V token alice notes:write)`、`B=$($V token bob notes:write)`、`A=$($V token admin notes:read)` のあと `$V sql "update users set role = 'admin' where handle = 'admin'"`。
- 作ったノートは `POST /notes/<id>/publish`（`-H 'content-type: application/json' -H 'if-match: "<バージョン番号>"' -d '{"visibility":"public","publishedRevision":null}'`）で公開する。トークンで作ったばかりのノートは `"0"`、PATCH するたびに 1 つ上がる。
- 長い本文は `L100=$(printf 'あ%.0s' $(seq 1 100))` のように作って JSON に入れる（`L99`、`L300`、`L200` も同じ）。
- 画面の操作は [web-notes.md](./web-notes.md) の前提と同じ（`<名前>@example.com` に届いたコードでログインし、playwright で ARIA の役割と名前で探す）。

- **ノートを作る。** alice で `{"title":"設計の方針","markdown":"$L100"}`（以下 `<T>`）、`{"title":"人事の手順","markdown":"$L100","visibility":"private"}`、`{"title":"短いメモ","markdown":"$L99"}`、bob で `{"title":"障害の対応","markdown":"$L100"}` と `{"title":"bob の非公開","markdown":"$L100","visibility":"private"}` を作り、1 秒ずつ空けてこの順に公開する（どれも 200）。
- **イベント。** `$V sql "select n.title, e.payload->>'feed', e.payload->>'authorType', e.payload->>'at' is not null from outbox_events e join notes n on n.id = (e.payload->>'noteId')::uuid where e.type = 'note.published' order by e.created_at"`。「短いメモ」だけ `feed` が空で、ほかは `new`。どれも `agent`、`t`。`$V sql "select title, last_feed_at is not null from notes order by title"` も「短いメモ」だけ `f`。
- **項目。** 数秒待ってから `$V sql "select n.title, f.kind, f.author_type from feed_items f join notes n on n.id = f.note_id order by f.at"`。「設計の方針」「人事の手順」「障害の対応」「bob の非公開」の 4 行で、どれも `new`・`agent`。
- **フィード。** `$V capture feed-alice -H "authorization: Bearer $W" http://localhost:18787/api/v1/feed`。200 で `items` が「障害の対応」「人事の手順」「設計の方針」の順。各項目の `kind` が `new`、`authorType` が `agent`、`at` が公開した時刻、`note` が `GET /notes` の同じノートと同じ。`nextCursor` は `null`。
- **他人と管理者。** `$B` で `feed-bob`。「bob の非公開」「障害の対応」「設計の方針」（alice の非公開は出ない）。`$A` で `feed-admin`。「障害の対応」「設計の方針」だけ。
- **24 時間以内の更新。** `$W` で `<T>` を `-H 'if-match: "0"' -d "{\"markdown\":\"$L100\n$L300\"}"` で PATCH し、`-H 'if-match: "1"'` で公開し直す。`note.published` の `feed` は空で、数秒待っても `feed_items` は 4 行のまま。
- **更新。** `$V sql "update notes set last_feed_at = last_feed_at - interval '25 hours' where title = '設計の方針'"` で、流してから 24 時間たったことにする。`-H 'if-match: "1"' -d "{\"markdown\":\"$L100\n$L300\n$L200\"}"` で PATCH し、`"2"` で公開し直す。数秒待つと `feed-alice-update` の先頭が「設計の方針」で `kind: "update"`、`authorType: "agent"`。もう 1 度、`-d "{\"markdown\":\"$L100\n$L300\n$L200\n$L300\"}"`（`"2"`）で PATCH して `"3"` で公開しても、流してから 24 時間以内なので増えない。
- **人が書いた版。** alice でログインして Cookie の秘密の値 `S` を取り（[auth.md](./auth.md) の **ログイン。**）、`-H "cookie: __Host-knowledge-session=$S" -H 'content-type: application/json' -d "{\"title\":\"画面のメモ\",\"markdown\":\"$L100\"}"` で `POST /notes`、同じ Cookie と `if-match: "0"` で公開する。数秒待つと、`$W` のフィードの先頭が「画面のメモ」で `authorType: "human"`。
- **読めなくなったノート。** `$V sql "update notes set deleted_at = now() where title = '障害の対応'"` のあと、`$W` と `$B` のフィードから「障害の対応」が消える（`feed_items` の行は残る）。`$V sql "update notes set deleted_at = null where title = '障害の対応'"` で戻すと、また出る。
- **ページ送り。** `$W` で `GET /feed?limit=2` を `feed-page-1`。2 件と `nextCursor`。`GET /feed?limit=2&cursor=<nextCursor>` を `feed-page-2`。重ならない続き。最後のページの `nextCursor` は `null`。`?cursor=x` は 400 で `code` が `BAD_REQUEST`。`?limit=101` は 400。
- **配り直しても増えない。** `$V sql "update outbox_events set dispatched_at = null"` で配信済みを消して数秒待つ。`dispatched_at` がまた埋まり、`$V sql "select count(*) from feed_items"` は前と同じ。
- **認証。** `$V capture feed-401 http://localhost:18787/api/v1/feed`。401、`www-authenticate: Bearer`。スコープのないトークン（[tags.md](./tags.md) の **認証。** と同じく、`$V token carol notes:read` のあと `api_tokens.scopes` を `'{}'` にする）で `feed-403`。403、`code` が `FORBIDDEN`。
- **画面。** alice でログインしてトップを開き、`link "フィード"` を押す。`region "フィード"` の `list` に API と同じ順で項目が並ぶ。「設計の方針」に `更新`、ほかに `新規`、`time` は公開日時、`aiGenerated: true` を送って作ったノートの項目に `AI`（`title` が「AI が半分以上を書いたノート」）、送らずに作ったノートと「画面のメモ」には `AI` がない。自分の非公開の「人事の手順」に `非公開`。題を押すと `/notes/<id>` の読む画面に移る。
- **画面の次へ。** 21 件以上の項目を作る（`for i in $(seq 1 21); do id=$(curl -s -X POST -H "authorization: Bearer $W" -H 'content-type: application/json' -d "{\"title\":\"まとめ $i\",\"markdown\":\"$L100\"}" http://localhost:18787/api/v1/notes | python3 -c 'import json,sys; print(json.load(sys.stdin)["id"])'); curl -s -o /dev/null -X POST -H "authorization: Bearer $W" -H 'content-type: application/json' -H 'if-match: "0"' -d '{"visibility":"public","publishedRevision":null}' "http://localhost:18787/api/v1/notes/$id/publish"; done`）。数秒待つと、`region "フィード"` に 20 件と `link "フィードの続きを表示"`（`/url: /?list=feed&feed=…`）。押すと URL が `/?list=feed&feed=…` になり、フィードの続きが出る。切り替えを入れる前の `/?feed=…` を開いても同じ続きが出る（[web-home.md](./web-home.md) の `web-home-legacy-url`）。
- **前回の確認位置。** `web-feed-check` の項目をすべて確かめる。
- **同じノートの掲載のまとめ。** `web-feed-group` の項目をすべて確かめる。サーバーの描画（組み直す前）は、`_next/static` の `script` だけを止めて見る（JavaScript を全部止めると Suspense の中身が差し込まれず、`chunks` を全部止めると `next dev` の CSS も落ちる）。
- **見た目。** スクリーンショットに切り替えとフィードの一覧が写っている（「すべての更新」の一覧は写らない）。コンソールにエラーと警告がない。
- **後片付け。** `$V down` してから `$V up` し直す（`DELETE /notes/{id}` はゴミ箱に移すだけで、行は 30 日残る）。

## Gotchas

- 項目はイベントの配信（1 秒おき）で作るので、公開してすぐの `GET /feed` にはまだ出ないことがある。数秒待ってから見る。
- 流すかは、公開したときと公開ノートに変えたときに決まる。PATCH しただけ（下書き）では何も起きず、公開し直したときに前に公開した版と比べる。
- 24 時間の間隔は `notes.last_feed_at` で決まる。検証では SQL で戻して試す。新規として流したノートも、24 時間以内の更新は流さない。非公開のうちに流した時刻からも数え、公開ノートに変えても消えない。
- `note` はノートのいまの見出しなので、改題すると過去の項目の題も変わる。`at` は公開した時刻（公開ノートに変えて流した項目は、変えた時刻）で、`note.updatedAt`（いまの公開中の版の公開日時）と違うことがある。
- 読めないノートの項目は API が除くので、続きがあっても `limit` 件より少なく返すことがある。画面では、項目が 0 件でも続きがあれば `status`「このページに表示できる項目はありません。「フィードの続きを表示」で続きを探せます。」と続きへのリンクを出す。
- フィードの項目の書き出しは、項目の版がいまも公開中の版のときだけ。流れなかった公開（24 時間以内など）でも公開中の版は変わるので、前の項目の書き出しは消え、「開くと最新のバージョン M」が付く。
- フィードを入れる前に公開したノートは流れていない（作り直さない）。検証は空のデータから始めるので当たらない。
- 並びは届いた順（`seq`）なので、公開日時が同じでも、配った順に並ぶ。公開日時の順と違う並びを作るには、`outbox_events` の `note.published` を `dispatched_at = now()` にして配信を止め、ほかを配ってから `null` に戻す（`web-feed-check` の確かめ方）。
