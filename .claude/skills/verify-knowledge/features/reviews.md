# 自分の PC の AI に頼むレビュー

書き手が編集画面から、自分の PC で動く AI の CLI（Claude Code・Codex CLI・GitHub Copilot CLI）に、下書きの全文か選んだ範囲のレビューを頼む。サーバーは AI を呼ばない。頼んだときの本文の写しを預かり、その依頼だけに使える秘密の値を返す。PC の側のプログラムは、その値で範囲の文だけを読み、結果を届ける。指摘は[下書きへの修正提案](./edit-suggestions.md)になり、書き手が 1 件ずつ決める。頼むだけでも、結果が届いても、下書きは変わらない。

## Sub-features

- `reviews-start`: `POST /notes/{id}/reviews`（ログインだけ）に `If-Match` と `{"agent","focus","instruction","scope"}`（どれも省けない。全文なら `scope` は `null`）。201 で `{"review","secret"}`。`secret` を返すのはここだけ。トークンは 403、`If-Match` がなければ 428、古ければ 409 `CONFLICT`、範囲が本文の外か空白だけなら 422 `REVIEW_SCOPE_INVALID`、決めていない AI の案が 100 件あれば 422 `TOO_MANY_SUGGESTIONS`。
- `reviews-latest`: `GET /notes/{id}/review` は、自分が頼んだいちばん新しいレビューを `{"review"}` で返し、なければ `null`。`state.kind` は `running`・`done`（`suggested` と `refused` の数）・`failed`（`failure` の種類）・`canceled`・`expired`。共同編集者が頼んだものは返さない。
- `reviews-again`: 同じノートで頼み直すと、前に頼んで動いていたものは `canceled` になる。1 人が 1 つのノートで動かせるのは 1 つ。
- `reviews-cancel`: `POST /notes/{id}/reviews/{reviewId}/cancel`（ログインだけ。`{}`）。もう終わっていれば、変えずに 200 でいまの依頼を返す。
- `reviews-manuscript`: `GET /reviews/{reviewId}/manuscript`（`secret` の Bearer だけ）は `{"agent","focus","instruction","text"}` だけを返す。ノートの ID・題・範囲の前後の文は返さない。
- `reviews-result`: `POST /reviews/{reviewId}/result`（`secret` の Bearer だけ）に `{"kind":"reviewed","items":[…]}`（30 件まで）か `{"kind":"failed","failure"}`。範囲に 1 か所だけある文の、文字だけの置き換えは `content.kind` が `text` の案、ほかの指摘は読むだけの `remark` の案になる。範囲にない文への指摘は案にせず、`refused` に数える。送り直すと、何も足さずに先の結果を返す。
- `reviews-grant`: `secret` でできるのは上の 2 つだけで、ほかの操作と MCP は 401。取り消したか、15 分を過ぎたか、（原稿は）結果を届けたあとなら 409 `REVIEW_CLOSED`。頼んだ人が共同編集者を外れるか、ノートがゴミ箱に入ると 404、頼んだ人が無効になると 401。
- `reviews-copy`: 本文の写し（`note_reviews.body`）は、動いている間だけ残る。終わると同じ更新で `null` になり、期限が切れて 1 時間たった行は毎時の `auth.purge-expired` が消す。ノートを完全に消すと、依頼もすべて消える。

- `web-review-ask`: 「レビューを依頼」を押したときだけ頼む。押すと、書きかけを保存してから、保存できた版で頼む。保存できないか、選んだ文の位置か中身が変わっていれば頼まない。全文には切り替えない。ほかの画面で先に変わっていれば（409）、最新の下書きに合わせて止まり、もう一度押すと頼む。応答を待つ間に閉じるか、食い違いなどで閉じられると、PC には渡さずに取り消す。応答だけが届かなければ、受け付けられていた依頼を取り消す。保存で初めて秘密情報が見つかったときも止まり、警告を見せてから頼む。開いている間に拡張を更新するか外して答えなくなったら、頼まずに再読み込みを案内する。
- `web-review-wait`: 待つ間はボタンが「AI レビュー中…」になり、編集を続けられる。開くと中止できる（下書きが食い違っているか、ほかの人が編集している間も）。画面は 5 秒おきに `GET /notes/{id}/review` を読み、終わると、件数・指摘なし・失敗を分けて知らせ、修正提案の一覧を読み直す。
- `web-review-failed`: 失敗すると「レビューできませんでした」と出て、開くとわけと次にすることが出る。導入で直るものには、手順へのリンクが付く。やり直しても、開き直したあとでも、対象（選んだ文か全文）は変わらない。全文にするのは「全文に切り替える」を押したときだけ。
- `web-review-setup`: `/settings/tokens` の「連携プログラムをダウンロード」は、このサイトの URL が入った `knowledge-ai-review.zip` を保存する。

## How to get to it (user POV)

- 編集画面の「AI レビュー」（全文）と、本文の文を選ぶと出るツールバーの「AI レビュー」（選んだ文）。どちらも、拡張機能がこのサイトで使える人にだけ出る。
- 入れ方は、メニューの「AI とつなぐ（MCP）」（`/settings/tokens`）の「編集画面から AI にレビューを依頼する」と、使い方の `/help/ai-review`。
- 読んで届けるのは、書き手の PC の連携プログラム（`apps/web/public/ai-review`）。MCP のツールと、OpenAPI の `secret` の 2 つの口はない。

## Driving it with verify.sh

Preconditions:

- `$V doctor` がすべて `ok`。
- `SA=$($V login alice)`。`C="cookie: __Host-knowledge-session=$SA"`、`J='content-type: application/json'`、`A=http://localhost:18787/api/v1`。
- alice のノートを作り、`id` を `N` に入れる: `$V capture reviews-note -X POST -H "$C" -H "$J" -d '{"title":"手順","markdown":"鍵をを用意する。次に回す。\n\n鍵をを回す。"}' $A/notes`。

- **頼む。** `$V capture reviews-start -X POST -H "$C" -H "$J" -H 'if-match: "0"' -d '{"agent":"claude_code","focus":["typo"],"instruction":null,"scope":{"start":0,"end":8}}' $A/notes/$N/reviews`。201 で `state.kind` が `running`。`review.id` を `I`、`secret` を `K` に入れる。`$V sql "select state, body is not null, secret_hash like '%knowledge_review%' from note_reviews"` は `running | t | f`（値そのものは残らない）。
- **原稿を読む。** `$V capture reviews-manuscript -H "authorization: Bearer $K" $A/reviews/$I/manuscript`。`text` は `鍵をを用意する。` だけ。同じ `$K` で `$A/notes/$N/draft` を読むと 401。
- **届ける。** `$V capture reviews-result -X POST -H "authorization: Bearer $K" -H "$J" -d '{"kind":"reviewed","items":[{"original":"をを","replacement":"を","reason":"重なっている"},{"original":"次に回す。","replacement":null,"reason":"範囲の外"},{"original":null,"replacement":null,"reason":"短くまとまっている"}]}' $A/reviews/$I/result`。200 で `state` が `done`、`suggested` が `2`、`refused` が `1`。もう一度送っても同じ応答で、`$V sql "select count(*) from note_suggestions"` は `2` のまま。`$V sql "select state, body is null from note_reviews"` は `done | t`。
- **書き手が決める。** `$V capture reviews-list -H "$C" $A/notes/$N/edit-suggestions`。`content.kind` が `text` の案は `at` が `1`（2 つ目の段落の同じ文ではない）、`remark` の案は `state` も `at` も `null`。どちらも `origin` が `{"kind":"review","agent":"claude_code","baseVersion":0}`。編集画面の「修正提案（2 件）」にも並び、提案元は「Claude Code 経由」。
- **頼み直しと取り消し。** もう 2 回頼む。1 つ目の `secret` で原稿を読むと 409 `REVIEW_CLOSED`。2 つ目を `cancel` すると `canceled` になり、結果を送っても 409 で、案は増えない。

- **画面。** 拡張機能のまねは `apps/e2e/tests/review-extension.ts` の `withReviewExtension`（ページを開く前に呼ぶ）。`pnpm --filter @knowledge/e2e e2e --project=flows ai-review` は、320px の幅で、選んだ文だけが原稿に入り、届いた提案を反映するまで下書きが変わらないことを見る。
- **連携プログラムと拡張機能。** `pnpm --filter @knowledge/web exec vitest run lib/ai-review` が、ZIP の展開・インストールから、ブラウザーの代わりに起動して結果を届けるところまでを、CLI の代わりを使って確かめる。本物の CLI・ブラウザー・OS は実機で見る。

## Gotchas

- `scope` の位置は、本文の改行を LF にそろえて数えた UTF-16 の単位で、画面の本文の位置と同じ。
- `text` の案が `remark` になっていたら、置き換えにできないわけは修正提案の登録と同じ（同じ文が範囲に 2 つある、見出し・表・コード・リンク・装飾の中、改行をまたぐ、1,000 文字を超える）。
