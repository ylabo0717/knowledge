# 下書きの確認を人に頼む

書き手が選んだ人にだけ、頼んだときの下書きの写し（原稿）を見せて確認を頼む。頼まれた人は、原稿を読み、コメントと修正提案を返し、確認済みにする。あとで下書きを直しても、頼まれた人に見えるのは頼んだときの原稿のまま。頼んでいる間も、書き手はいつでも書いて公開できる。

## Sub-features

- `peer-reviews-request`: `POST /notes/{id}/peer-reviews`（持ち主のログインだけ。`If-Match` と `{"reviewers":["bob"],"message":"…"}`）。201 で、頼んだ人ごとの依頼。同じ `version` をもう頼んである人には同じ `id` が返る。下書きが変わっていれば 409 `CONFLICT`、頼めない人が 1 人でもいれば 422 `PEER_REVIEWERS_NOT_FOUND` で、だれにも頼まない。
- `peer-reviews-list`: `GET /notes/{id}/peer-reviews`（持ち主と共同編集者）。`state` と、頼んだあとで下書きが変わったか（`changed`）、決めていない案の数（`openSuggestions`）。`GET …/{reviewId}/diff` は、原稿からいまの下書きへの差分。
- `peer-reviews-read`: `GET /peer-reviews` は自分が頼まれた依頼、`GET /peer-reviews/{reviewId}` は原稿と依頼文。原稿の添付ファイルも読める。ほかの人の依頼、取り消された依頼、ゴミ箱のノート、持ち主が代わったノートの依頼は、どれも 404。下書き・履歴（`/notes/{id}/draft`・`/revisions`）は読めないまま。
- `peer-reviews-suggest`: `POST /peer-reviews/{reviewId}/suggestions`。コメントなら `{"reason"}`、修正提案なら `{"original","replacement"}`（`reason` は省ける）。書き手の `GET /notes/{id}/edit-suggestions` に `origin.kind` が `peer` で出て、ふつうの修正提案と同じに反映・見送りをする（[edit-suggestions.md](./edit-suggestions.md)）。コードの中の直しは、反映のボタンのない指摘（`content.kind` が `remark`）になる。
- `peer-reviews-confirm`: `POST /peer-reviews/{reviewId}/confirm`（頼まれた人のログインだけ。トークンは 403）。その原稿にだけ付き、頼み直された原稿には付かない。
- `peer-reviews-cancel`: `POST /notes/{id}/peer-reviews/{reviewId}/cancel`（持ち主のログインだけ）。頼まれた人は、原稿と、原稿を通して読めていた添付ファイルを、すぐに読めなくなる。返ってきた案は残る。
- `peer-reviews-diff-between`: `GET /peer-reviews/{reviewId}/diff?from=<前の依頼>`。頼み直されたときに、自分が読める 2 つの原稿の変わった所だけを読む。

## How to get to it (user POV)

- REST だけ（画面と MCP は、まだない）。

## Driving it with verify.sh

Preconditions: `$V doctor` がすべて `ok`。alice・bob・carol で `login` し、Cookie を `CA`・`CB`・`CC` に入れる。alice で画像（`POST /attachments`。Cookie のほかに `origin: http://localhost:13000` が要る）を本文に入れたノートを作り、公開しない。

- **頼む。** `if-match: "0"` で bob と carol に頼むと 201 で 2 件。同じ要求を送り直すと同じ `id` で、`$V sql "select count(*) from peer_reviews"` は `2` のまま。
- **読める人。** bob は自分の依頼と画像を読める（200）。carol が bob の依頼の `id` で読むと 404。頼まれていない dave は画像も 404。bob が `/notes/{id}/draft` と `/notes/{id}/revisions` を読むと 404。
- **返して確認する。** bob が修正提案を 1 件返し、確認済みにする。alice の一覧で bob だけが `confirmed`。
- **直したあと。** alice がその案を `apply` すると、一覧の `changed` が `true`。bob が読み直しても原稿は元のまま。alice が `if-match: "1"` で頼み直すと、新しい依頼は `requested` で、前の依頼は `confirmed` のまま。bob は 2 つの原稿の差分を読める。
- **取り消す。** alice が carol の依頼を取り消すと、carol は原稿も画像も 404。案を送っても 404。
- **公開は止まらない。** 依頼が残ったまま alice が公開でき、bob の原稿は変わらない。

## Gotchas

- 一覧の `id` は、受け取った側（`/peer-reviews`）と書き手の側（`/notes/{id}/peer-reviews`）で同じ。
- 原稿の HTML は頼んだときに作る。リンク先のノートをあとで公開しても、頼み直すまで原稿のリンクは変わらない。
