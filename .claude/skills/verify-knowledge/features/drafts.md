# 最近の下書きと編集位置の再開

書きかけのノートに戻るための入口。本人の「未公開のノート」と「公開後に公開していない変更があるノート」を、下書きを更新した新しい順に `GET /me/drafts` で返す。画面はヘッダーのメニューの「最近の下書き」（直近 3 件）と検索の「自分の下書き」。全件は「自分のノート」（[own-notes.md](./own-notes.md)）で見る。書く画面は、離れたときのカーソルと画面の中のカーソルの高さを同じ端末の localStorage に残し、同じ本文で開き直したときだけそこから再開する。

## Sub-features

- `drafts-list`: `GET /me/drafts` は `{"drafts":[{"id","number","title","provisionalTitle","excerpt","aiGenerated","publishedRevision","lastEditedByType","updatedAt"}],"nextCursor","highlights"}`。下書きの更新日時（`notes.updated_at`）の新しい順、同じ日時なら ID の降順。`limit`（1〜100、既定 20）と `cursor` で続き。壊れた `cursor` は 400。
- `drafts-exclusions`: ゴミ箱のノート、ほかの人のノート（管理者でも）、公開したまま変えていないノート（変えて元に戻したものも）は並ばない。公開し直すと消える。
- `drafts-provisional-title`: 題が空なら、本文の最初の意味のある行（見出しや箇条書きの印、コードブロックを除く）を 30 文字までの仮の見出しにして `provisionalTitle` で返す。秘密情報の疑いがあるか検査が終わらなかった本文は `null`。題があれば `null`。
- `drafts-search`: `?q=` で自分の下書きの題か本文を探し、本文の一致したところの `excerpt` を付ける（`q` がないとき・秘密情報の疑いがあるときは `null`）。`match` は `all`（既定。空白で区切ったどの語も含む、8 語まで。`ERR_42` は番号全体で照合し `ERR_420` に一致しない）・`partial`（番号の途中にも一致）・`literal`。保存した直後から見つかる。空白だけ・201 文字以上・9 語以上の `all` は 400。ほかの人（管理者も）の検索には出ない。
- `web-drafts-search`: ヘッダーの検索の `group "自分の下書き"`（5 件まで。押すと書く画面）、`/search` の先頭の `region "自分の下書き"`（3 件まで。多ければ `link "一致する自分のノートをすべて見る"` で `/me/notes?q=…&match=…`。`match` は結果のページと同じ（おすすめなら `all`。`partial` なら付かない）。移った先には、一致する公開したノートも並ぶ）。記事に並んだノートは重ねない。タグ・期間・ブックマーク内・タイトルのみ・ほかの人で絞った検索と、2 ページ目からは出ない。
- `drafts-auth`: なしは 401。トークンは `notes:read`。
- `drafts-no-store`: 応答に `cache-control: private, no-store`（画面の `/api/v1` の中継を通しても同じ）。
- `web-recent-drafts`: ヘッダー（`banner`）の `button "メニュー"` を押すと `menu` の先頭に「最近の下書き」として直近 3 件の `menuitem`（題か仮の見出しか「無題」、日時、番号（`#12`）、「未公開」か「未公開の変更」、下書きに AI 生成の印があれば `AI`（`title` が「AI が半分以上を書いたノート」））、その下に `menuitem "自分のノート"`（`/me/notes`）。下書きがなければ「下書きはありません」。キーボードで選べ、Esc で閉じるとボタンにフォーカスが戻る。`link "書く"` はこれまでどおり `/notes/new`。
- `web-drafts-redirect`: 前にあった一覧の `/drafts` は 307 で `/me/notes` へ移す。`q` と `match` は引き継ぎ、`cursor` は捨てる。
- `web-edit-position`: 書く画面で離れたときの位置を `localStorage` の `knowledge:edit-positions:<利用者の ID>` に残す（ノートの ID、本文の指紋、`anchor`・`head`・`top`。本文そのものは残さない）。次に開いて本文が同じなら、カーソルを戻してエディターにフォーカスし、カーソルの行を同じ高さに見せる。本文が違えば（ほかの端末で書き換えた）先頭からで、フォーカスもしない。カーソルが先頭のまま離れたら何も残さない。

## How to get to it (user POV)

- 画面のヘッダーのメニューの「最近の下書き」。
- 書く画面（`/notes/<id>/edit`）を開き直す（メニューから、読み込み直し、ブラウザーの戻る）。
- Bearer トークンか画面のセッションで `GET /api/v1/me/drafts`。MCP では `list_drafts`。

## Driving it with verify.sh

Preconditions:

- `$V doctor` がすべて `ok`。`W=$($V token alice notes:write)`（`notes:read` も持つ）と `B=$($V token bob notes:write)`。
- alice が `POST /notes` でノートを作る: 公開して本文を書き換えたもの、公開して変えていないもの、ゴミ箱に移したもの、題が空で本文が `今日の打ち合わせメモ` のもの。bob も 1 つ作る。
- 古い日時の下書きは、作ったあとに `$V sql "update notes set updated_at = '<日本時間の昨日>' where id = '<id>'"` で作る。

- **一覧。** `$V capture drafts-alice -H "authorization: Bearer $W" http://localhost:18787/api/v1/me/drafts`。200 と `cache-control: private, no-store`。題が空のメモ（`"title":""`, `"provisionalTitle":"今日の打ち合わせメモ"`）、昨日書き換えた公開ノート（`publishedRevision` が数）の順。変えていない公開ノートとゴミ箱のものはない。bob のトークンなら bob のものだけ。
- **一般の一覧は変わらない。** `GET /notes?author=alice` の並びと件数は前と同じ（公開ノートは公開した日時の順のまま）。
- **ページ送り。** `?limit=1` で `nextCursor`、それを `cursor` に付けると次の 1 件。`?cursor=xxx` は 400。
- **探す。** `?q=打ち合わせ` で題が空のメモだけが `excerpt` つきで返り、bob のトークンでは 0 件。画面のヘッダーの検索で「打ち合わせ」と打つと `group "自分の下書き"` に出て、Enter で開いた `/search` の先頭にも出る。
- **公開し直す。** 書き換えた公開ノートを `POST /notes/<id>/publish` すると一覧から消える。
- **画面のメニュー。** alice でログインし、`button "メニュー"` を押す。`menu` の ARIA の先頭に下書きの `menuitem` が 3 件まで（4 件以上あれば 3 件）、その下に `menuitem "自分のノート"`。Enter で開き、↓ で項目へ、Esc で閉じると `document.activeElement` が `button "メニュー"`。下書きのない人は「下書きはありません」。
- **編集位置。** 長い本文のノートを開き、下のほうの行の末尾をクリックしてから、ヘッダーのリンクで別の画面へ移る。localStorage に位置が残り、本文の文字列は入っていない。メニューから開き直すと、エディターにフォーカスがあり、`window.scrollY` とその行の画面の高さが離れる前と同じ。そのまま打つと、その行の末尾に入る。API で本文を書き換えてから開き直すと、先頭からでフォーカスはない。別のブラウザーの文脈（localStorage が空）でも先頭から。

## Gotchas

- 下書きの日時は `notes.updated_at`（作成と本文・題・タグの更新でだけ変わる）。公開・公開範囲の変更・編集セッションの区切りでは変わらないので、並びを確かめるときは `updated_at` を書き換える。
- 画面は `next dev` なので副作用が 2 回走る（React の StrictMode）。編集位置は片付けのときにも残すので、1 回目の片付けで書いた値を 2 回目が読む。本番の 1 回だけの動きと同じ結果になるかで確かめる。
- Playwright の `click` は、固定したヘッダーの中のリンクでもページを送ってから押す。編集位置を確かめるときは、離れるリンクを `dispatchEvent('click')` で押す（人の操作は送らない）。
- エディター（CodeMirror）は見えている行だけを描く。下のほうの行を探す前に `window.scrollTo(0, document.documentElement.scrollHeight)` で送る。
- `__Host-` の Cookie を `context.addCookies` で入れるときは `url` ではなく `domain: 'localhost', path: '/'` で渡す。
