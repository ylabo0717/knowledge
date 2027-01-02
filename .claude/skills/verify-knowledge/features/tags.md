# タグ

タグは本文に書かず、題と同じくノートの項目 `tags`（`POST /notes`・`PATCH /notes/{id}` の本文、MCP の `create_note`・`update_note`、書く画面のタグの欄）で付ける。本文の `#` はタグにならない。タグは下書きに付き、版に写り、公開するとほかの人に見える（下書きのうちは `GET /tags` にも一覧にも出ない）。タグは付けた人の表記のまま保存して見せる（全角と半角を NFKC でそろえ、前後の空白を除き、続いた空白と改行・制御文字は 1 つの空白にする）。同じタグかは、表記を小文字にした鍵で比べるので、`API`・`ａｐｉ`・`Api` は表記が違っても同じタグで、1 つのノートには最初の 1 つだけが残る。1 ノート 16 個まで、1 つ 50 文字まで。空白だけのもの・`.`・`..` は 400。`GET /api/v1/tags` は、読めるノート（一覧の `GET /notes` と同じく、公開したノートのうち公開ノートと自分の非公開ノート。ゴミ箱は除き、管理者のトークンでも他人の非公開ノートは数えない）に付いたタグを、付いているノートの数とともに、数の多い順（同じなら鍵の文字コードの順）に返す。表記は、読む人の一覧に並ぶ公開済みのノートでいちばん多いもの（同じ数なら文字コードの順で先のもの）。数えるノートのないタグは返さない。`GET /notes` と `GET /search` の `tag` も鍵で絞り込む。画面では `/tags` にタグの一覧を数とともに並べ、`/tags/<タグ>` にそのタグのノートを公開日時の新しい順に 20 件ずつ並べる（中身は `GET /notes?tag=`）。どちらもログインが要る。

## Sub-features

- `tags-list`: `GET /tags` の形（`{"tags":[{"name":…,"count":…}]}`）と並び（数の多い順、同じなら鍵の文字コードの順）。
- `tags-visibility`: 公開ノートと自分の非公開ノートだけを数える。他人の非公開ノートは管理者のトークンでも数えない。公開していない下書きのタグとゴミ箱のノートは数えない。数えるノートのないタグ（公開し直して外したものなど）は出ない。
- `tags-names`: 「GitHub Copilot」「LLM」「C++」のように、空白・大文字・記号を含む表記のまま付けられる。ノートには付けた人の表記、`GET /tags` などの集めて見せるところには、読む人の一覧でいちばん多い表記を出す。ほかの人の非公開ノートと下書きにだけある表記は出ない。`GET /notes?tag=` と `GET /search?tag=` は表記を問わない。
- `tags-cache`: 読む人によって数が変わるので、応答に `cache-control: private, no-store`（画面の `/api/v1` の中継を通しても同じ）。
- `tags-auth`: トークンなしは 401（`www-authenticate: Bearer`）、スコープのないトークンは 403、`notes:read` で読める。
- `web-tags-index`: `/tags` に `heading "タグの一覧" [level=1]` と `list "タグ"`。各項目は `link "<タグ> <数> 件"`（`/url: /tags/<エンコードしたタグ>`）で、API と同じ順。1 行に 1 つ、名前を左、数を右に薄く出す（幅が広ければ 2〜3 列）。タグがなければ「タグはまだありません。…」。
- `web-tags-notes`: `/tags/<タグ>` に `heading "タグ「<タグ>」のノート" [level=1]`（URL の表記が違っても `GET /tags` の表記。まだ使われていないタグなら URL の表記）、`navigation "人気のタグ"`（`web-tags-popular`）、そのタグのノートの `list`（項目はトップの一覧と同じ）。見出しの下に `button "フォロー"`（[follows.md](./follows.md) の `web-follows-button`）。続きがあれば `link "次へ"`（`/url: /tags/<タグ>?cursor=…`）。ノートがなければ「このタグのノートはありません。」。
- `tags-field`: タグは `tags` で付ける。本文の `#語` はタグにならない。タグだけを変えても `hasUnpublishedChanges: true` になり、公開すると一覧のタグが変わる。版の全文（`GET /notes/{id}/revisions/{n}`）に `tags`、版の復元はタグも戻す。
- `web-tags-input`: 書く画面の題の下に `button "タグを追加"`（打つ欄は使わないあいだ畳む）。押すと `combobox "タグ"` が開いて入る（題から Tab で移って Enter でも同じ）。打って Enter か読点・カンマ（全角も）でタグになり（先頭の `#` は外す。空白では確定しない。確定時に `#当番 #鍵 ＃引継ぎ` は 3 個に分かれ、`GitHub Copilot` と候補の `Issue #36` はそれぞれ 1 個のまま）、`list "付けたタグ"` に `<タグ>` と `button "タグ「<タグ>」を外す"`。付けたタグは畳んでも並んだまま。欄が空のあいだは、下に重ねて `list "自分がよく付けるタグ"`（`GET /me/notes/counts` の多い順に 8 個まで、付けたタグを除く）が出て、Tab か押して付けられる。下の行は動かない。欄と候補の外へ出る（Tab・クリック）と打ちかけの文字もタグにし、欄に残る語がなければ `button "タグを追加"` に戻る。空の欄で Backspace を押すと最後のタグを外す。日本語の変換中の Enter（CDP の `Input.imeSetComposition` のあと）と、Safari の確定の Enter（`keyCode` 229・`isComposing` false の `keydown`）ではタグにしない。`うんよう、` を変換して `運用、` で確定するとタグになる。改行かタブの入った文字を貼り付けると、そこで区切って付ける。打ったときの候補は `GET /tags` のタグ（`datalist`）で、小文字だけで打った語（`llm`）は、候補に同じタグがあればその表記（`LLM`）で付く。ちょうど 16 個付けると欄を畳み、「タグは 16 個までです。外すと追加できます」。1 個ある状態で `t0` から `t16` までをカンマで区切って確定すると「15 個を追加しました」と出て、欄を離れても `t15, t16` が残る。1 個外し、欄を `t16` に直して Enter で追加できる。51 文字のタグは付かず、50 文字までの案内とともに欄に残る。
- `web-tags-popular`: トップと `/tags/<タグ>` の見出しの下に `navigation "人気のタグ"`。トップでは、幅 1280px 以上なら一覧の右の列に「人気のタグ」の名前（読み上げは `navigation` の名前だけ）と並び、それより狭ければ一覧の上に出る。`GET /tags` の上から 10 個（幅 640px 未満では 3 個。選んだタグはいつも）を `link "<タグ>"`（数は出さない）（`/url: /tags/<エンコードしたタグ>`）で並べ、最後に `link "すべてのタグ"`（`/url: /tags`）。タグのページでは、いまのタグ（URL の表記が違っても見分ける）を `link "タグ「<タグ>」の絞り込みを外す"`（`/url: /`、見た目は `<タグ> ×`）にし、上位 10 個に入らなければ最後に足す。タグが 1 つもなければ何も出さない。
- `web-tags-icons`: タグの札（トップの人気のタグ・ノートの一覧・読む画面・書く画面の付けたタグ）と `/tags` の各行と自分のノートの絞り込みで、名前の左にアイコン。`typescript` や `linux` など、公式の条件で使える製品はロゴ（`img`、`alt` は空）、ほかの知っているタグは線画、知らないタグは丸に #（対応は `apps/web/lib/tag-icon.ts`）。読み上げでは飛ばすので、リンクの名前は変わらない。`/tags` の下の「アイコンの出典」を開くと、作者とライセンスのリンクが出る。
- `web-tags-links`: ヘッダーのメニューの `menuitem "タグ"`、トップの人気のタグ、ノートの一覧（トップ・検索・タグのノート）と読む画面の `list "タグ"` の各タグから移れる。ログインしていなければ `/login?next=<元のパス>` に移る。

## How to get to it (user POV)

- Bearer トークン（`notes:read` 以上）か、画面のログインのセッションで `GET /api/v1/tags`。
- 画面のヘッダーのメニューの「タグ」。ノートの一覧と読む画面のタグ。書く画面のタグの欄。
- URL を直接開く（`/tags`、`/tags/<タグ>`）。

## Driving it with verify.sh

Preconditions:

- `$V doctor` がすべて `ok`。`$V sql "select count(*) from notes"` が `0`。
- `W=$($V token alice notes:write)`、`B=$($V token bob notes:write)`、`A=$($V token admin notes:read)` のあと `$V sql "update users set role = 'admin' where handle = 'admin'"`。
- 作ったノートは `POST /notes/<id>/publish`（`-H 'content-type: application/json' -H 'if-match: "0"' -d '{"visibility":"public","publishedRevision":null}'`）で公開する。公開するまでタグは付かない。
- 画面の操作は [web-notes.md](./web-notes.md) の前提と同じ（`<名前>@example.com` に届いたコードでログインし、playwright で ARIA の役割と名前で探す）。

- **ノートを作る。** alice で `{"title":"設計の方針","tags":["設計","API"],"markdown":"本文の #見出しではない語"}`、`{"title":"索引の作り方","tags":["設計","ａｐｉ"]}`、`{"title":"人事の手順","tags":["人事","Api"],"visibility":"private"}`、`{"title":"書きかけ","tags":["下書き"]}`、bob で `{"title":"障害の対応","tags":["運用","設計"]}` と `{"title":"bob の非公開","tags":["秘密の作業"],"visibility":"private"}` を `POST /notes` で作り（どれも 201。応答の `tags` は送った表記で、全角と半角だけがそろう。「索引の作り方」は `["設計","api"]`）、「書きかけ」のほかを公開する（200）。`{"tags":[" 　"]}` は 400。
- **件数と並び。** `$V capture tags-list -H "authorization: Bearer $W" http://localhost:18787/api/v1/tags`。200 で `{"tags":[{"name":"API","count":3},{"name":"設計","count":3},{"name":"人事","count":1},{"name":"運用","count":1}]}`。`API`・`api`・`Api` は 1 件ずつなので、表記は文字コードの順で先の `API`。数が同じなら鍵の文字コードの順（`api` が `設計` より先）。`下書き`（公開していない）と `秘密の作業`（bob の非公開）は出ない。
- **鍵は 1 つ、表記は付けたまま。** `$V sql "select key from tags order by key"` に `api` が 1 行あり、`下書き`・`見出しではない語` はない。`$V sql "select n.name from note_tags n join tags t on t.id = n.tag_id where t.key = 'api'"` が `API`・`api`・`Api`。`$V sql "select count(*) from note_tags"` が 9。`$V sql "select tags from notes where title = '書きかけ'"` は `{下書き}`（下書きには付いている）。
- **他人と管理者。** `$B` で `tags-list-bob`。`[{"name":"設計","count":3},{"name":"API","count":2},{"name":"秘密の作業","count":1},{"name":"運用","count":1}]`（alice の非公開の `人事` は出ず、`API` は 2）。`$A` で `tags-list-admin`。`[{"name":"設計","count":3},{"name":"API","count":2},{"name":"運用","count":1}]`（管理者のトークンでも、だれの非公開も数えない）。
- **表記の違う絞り込み。** `$W` で `GET /notes?tag=%EF%BC%A1%EF%BC%B0%EF%BC%A9`（`ＡＰＩ`）を `tags-notes-filter`。alice の 3 件で、各ノートの `tags` は付けた表記のまま（`API`・`api`・`Api`）。`?tag=api` も同じ 3 件。数秒待って索引ができてから、`GET /search?q=%E3%81%AE&tag=API`（`q=の`）も同じ 3 件。
- **ゴミ箱。** `$W` で `DELETE /notes/<索引の作り方の id>`（204）のあと、`$W` の `GET /tags` で `API` と `設計` が 2 になる（配るのを待たずに）。`POST /notes/<id>/restore`（`-H 'content-type: application/json' -d '{}'`、200）で戻すと 3 に戻る。
- **外したタグ。** `$B` で bob の「障害の対応」を `-H 'if-match: "0"' -d '{"tags":["設計"]}'` で PATCH する（200、`hasUnpublishedChanges: true`、題と本文はそのまま）。公開し直すまで `$W` の `GET /tags` の `運用` は 1 のまま。`-H 'if-match: "1"'` で公開し直す。`$W` の `GET /tags` から `運用` が消える。`$V sql "select count(*) from tags where key = '運用'"` は 1 のまま（行は残り、数えるノートがないので返さない）。
- **認証。** `$V capture tags-list-401 http://localhost:18787/api/v1/tags`。401、`code` が `UNAUTHORIZED`、`headers.txt` に `www-authenticate: Bearer`。`N=$($V token carol notes:read)` と `$V sql "update api_tokens set scopes = '{}' where token_hash = encode(sha256('$N'::bytea), 'hex')"` のあと、`$N` で `tags-list-403`。403、`code` が `FORBIDDEN`。
- **ログインしていない画面。** `$V page web-tags-login /tags`。ブラウザーの中で `/login?next=%2Ftags` に移り、`aria.txt` に `heading "knowledge にログイン" [level=1]`。`/tags/%E8%A8%AD%E8%A8%88` も `/login?next=%2Ftags%2F%25E8%25A8%25AD%25E8%25A8%2588` に移る。
- **タグの一覧の画面。** alice でログインし、ヘッダーの `button "メニュー"` を開いて `menuitem "タグ"` を押す。URL が `/tags` になり、`heading "タグの一覧" [level=1]`、`list "タグ"` に API と同じ順で `link "API 3 件"`（`/url: /tags/API`）、`link "設計 3 件"`（`/url: /tags/%E8%A8%AD%E8%A8%88`）、`人事`、`運用`（外したあとなら出ない）。
- **タグのノートの画面。** `link "設計 3 件"` を押す。URL が `/tags/%E8%A8%AD%E8%A8%88` になり、`heading "タグ「設計」のノート" [level=1]`、`navigation "人気のタグ"` に `link "タグ「設計」の絞り込みを外す"`（`/url: /`）と `link "すべてのタグ"`、`list` に公開日時の新しい順で、bob の「障害の対応」、alice の「索引の作り方」「設計の方針」。各項目の `list "タグ"` のタグもリンクで、「索引の作り方」の 「api」の `link` を押すと `/tags/api` に移る。
- **本文の # はリンクにしない。** 「設計の方針」の読む画面で、本文の「#見出しではない語」は文字のままで、リンクがない。読む画面の上の `list "タグ"` の 「API」の `link`（`/url: /tags/API`）が alice の 3 件を開く。`/tags/api`（違う表記）も同じ 3 件で、見出しはどちらも `タグ「API」のノート`。
- **空白と記号を含むタグ。** alice で `{"title":"道具の比べ方","tags":["GitHub Copilot","C++","C#","100%/?&"]}` を作って公開する。応答と `GET /tags` に同じ表記で並ぶ。`/tags/GitHub%20Copilot`・`/tags/C%2B%2B`・`/tags/C%23`・`/tags/100%25%2F%3F%26` のどれにも「道具の比べ方」が 1 件並び、見出しは付けた表記。`GET /notes?tag=github%20copilot`・`?tag=c%2B%2B` も 1 件で、`PUT /tags/C%23/follow` は 200。
- **書く画面のタグの欄。** alice で新しいノートを開き、`textbox "タイトル"` に `タグの欄` を入れ、`button "タグを追加"` を押す。何も打たないうちは、欄の下の `list "自分がよく付けるタグ"` に、alice のノートに付けたタグが多い順に 8 個まで `button "タグ「設計」を付ける"` の形で並ぶ（Tab で移って Enter でも付けられ、付けたタグと、打っているあいだは出ない。タグを使ったことのない人には並び自体がない）。`combobox "タグ"` に `#設計` と打って Enter、`運用、` と打つ（読点で確定）。`list "付けたタグ"` に `設計` と `運用`。`github copilot` と打って Enter を押すと、使われている表記の `GitHub Copilot` が付く（× で外しておく）。`button "タグ「運用」を外す"` を押すと `運用` が消える。「保存済み」になったら `$V sql "select tags from notes where title = 'タグの欄'"` が `{設計}`。`button "公開設定へ"` から `button "全員に公開"` で公開すると、読む画面の `list "タグ"` に 「設計」の `link`。
- **次へ。** 21 件以上のノートに同じタグを付けて公開する（`for i in $(seq 1 21); do id=$(curl -s -X POST -H "authorization: Bearer $W" -H 'content-type: application/json' -d "{\"title\":\"まとめ $i\",\"tags\":[\"まとめ\"]}" http://localhost:18787/api/v1/notes | python3 -c 'import json,sys; print(json.load(sys.stdin)["id"])'); curl -s -o /dev/null -X POST -H "authorization: Bearer $W" -H 'content-type: application/json' -H 'if-match: "0"' -d '{"visibility":"public","publishedRevision":null}' "http://localhost:18787/api/v1/notes/$id/publish"; done`）。`/tags/%E3%81%BE%E3%81%A8%E3%82%81` に 20 件と `link "次へ"`（`/url: /tags/%E3%81%BE%E3%81%A8%E3%82%81?cursor=…`）。押すと残りの 1 件で、`link "次へ"` はない。
- **ノートのないタグ。** `/tags/%E3%81%AA%E3%81%84`（`ない`）は「このタグのノートはありません。」。
- **見た目。** スクリーンショットにタグの一覧とノートの一覧が写っている。コンソールにエラーと警告がない。
- **後片付け。** `$V down` してから `$V up` し直す（`DELETE /notes/{id}` はゴミ箱に移すだけで、行は 30 日残る）。

## Gotchas

- 下書きのタグ（`notes.tags`）は、公開するまで `GET /tags` にも `note_tags` にも一覧にも出ない。トークンで作っただけのノートも同じ。
- 付いているタグの表記だけを直すには、× で外して打ち直す（付いたまま打っても、同じタグなので足さない）。直したものは未公開の変更になり、公開し直すと `GET /tags` の数え方も変わる。
- 前からのタグ（0082 のマイグレーションより前）は、小文字にそろえた表記のまま残る。検証は空のデータから始めるので当たらない。
- `tags` の行はノートから外れても残る。`$V sql "select count(*) from tags"` と `GET /tags` の件数は合わないことがある。
- 並びは鍵の文字コードの順で、読みの順ではない（英字が先で、漢字は Unicode の番号の順）。
- パスのタグは URL エンコードして書く。ログインへの移動の `next` には、エンコードしたパスがもう一度エンコードされて入る（`%25E8…`）。
- マイグレーション 0030 で、それまで本文の `#タグ` から付けていたタグ（`note_tags`）を、そのノートのすべての版と下書きの `tags` に写した。新しい検証を満たすもの（50 文字まで、当時は空白なし）を名前の順に 10 個までで、写さなかったものは `note_tags` からも外した。本文の `#…` は文字のまま残る。検証は空のデータから始めるので当たらない。
