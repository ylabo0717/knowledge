# ユーザー

`GET /api/v1/users/<ユーザー名>` は、そのユーザー名の人（`id`・`handle`・`displayName`・`disabled`・`email`・`introduction`・`pickedNotes`）を返す。ユーザー名は大文字と小文字を区別する（`GET /notes?author=` と同じ）。利用の終了などで無効になった人も返し、`disabled: true` で知らせ、`email` と `introduction` は null。いなければ 404 `USER_NOT_FOUND`。その人のノートは `GET /notes?author=<ユーザー名>` で読む（[notes.md](./notes.md)）。`GET /api/v1/authors?q=<語>` は、表示名かユーザー名に語を含む「書いた人」の候補を、その人の読めるノートの数とともに返す（ユーザーの一覧ではない。画面のヘッダーの検索の「人」の候補。[web-home.md](./web-home.md)）。

## Sub-features

- `users-get`: いる人は 200 で `{"id":…,"handle":…,"displayName":…,"disabled":…,"email":…,"introduction":{"affiliation":…,"bio":…,"interests":[…],"interestsUpdatedAt":…}}`。画面の `/users/<ユーザー名>` は名前の下に `@ユーザー名` を表示し、`email` が null でないときだけ `mailto:` のリンクを表示する。
- `users-introduction`: 本人がログインのセッションで `PATCH /api/v1/me` に `{"baseIntroduction":…,"introduction":{"affiliation":…,"bio":…,"interests":[…]}}`（baseIntroduction は GET /me で確認した変更前の自己紹介。省くと 400、3 項目とも送った値と同じなら 200、それ以外の内容に変わっていれば 409）を送ると 200 で、`GET /users/<ユーザー名>` に出る。空白はまとめ、NFKC と小文字でそろえて同じ興味は 1 つにする。興味が変わったときだけ `interestsUpdatedAt` が新しくなり、空にすると null。6 つ以上・区切り（`,` `，` `、`）入り・項目の不足は 400。
- `web-users-introduction`: 設定の `region "プロフィール"` の `textbox "表示名"`・`"所属や役割"`・`"ひとこと"`・`"最近の興味"`（「、」区切り）は 1 つのフォームで、`button "保存する"` は書き換えるまで押せない。押すと書き換えた分だけを `PATCH /me` で変更前の値（`baseDisplayName`・`baseIntroduction`）と一緒に送り「プロフィールを保存しました」。別の画面で先に変えていれば 409 で「ほかの画面で変更されました」と出て、書いた文字は残る。未保存の間は `button "元に戻す"` が並ぶ。最近の興味は重なりをまとめて並べ、個別に外せる。上限を超えた項目には「上限を超えています」。人のページの `region "プロフィール"` に出て、書いていない項目は欄ごと出ない。自分のページには `link "自己紹介を編集"`。
- `web-users-tags`: 人のページの `navigation "よく書くタグ"` に、その人の読めるノートに多いタグが 5 つまで（API は `GET /api/v1/tags?author=<ユーザー名>`）。押すと `/users/<ユーザー名>?tag=<タグ>` でそのタグのノートだけになり、選んだタグは `link "タグ「<タグ>」の絞り込みを外す"`。
- `users-picked-notes`: ログインのセッションで `PUT /api/v1/me/picked-notes` に `{"baseNoteIds":[…],"noteIds":[…]}`（baseNoteIds は人のページで確認した順の ID。各 3 つまで）を送ると、送った順の `pickedNotes` が返り、`GET /users/<ユーザー名>` にも出る。ほかの人のノート・未公開のノートが混ざると 404 で何も変えない。ほかの画面でも末尾に足していれば 3 件まで両方残る。別の並びに替えていたら 409 で保存しない。4 つ以上・重なりは 400、トークンは 403。
- `web-users-picked-notes`: 公開した自分のノートの編集画面で、本文の下の `button "まず読んでほしい"` を押すと `[pressed]` になり、人のページの `heading "まず読んでほしいノート"` の下にカードが出る。4 件目を選ぶと入れ替えの欄に現在の 3 件の番号と題が出る。「キャンセル」なら並びが変わらない。1 件選んで「入れ替える」を押すとその位置だけが替わる。応答だけが届かなければ、同じ操作を繰り返しても再送せず、選択中に戻る。読者の画面でも 3 件の並びを確かめる。非公開にしたノートは、ほかの人には出ない。
- `users-common-ground`: `GET /api/v1/users/<ユーザー名>/common-ground` は `items` に `comment`・`link`（`by` は `me` か `them`）・`interests`・`tag` の順で接点を返す。非公開のノートと AI（トークン）のコメントは使わない。自分・無効の人・接点なしは空、いない人は 404。画面では、ほかの人のページの `heading "あなたとの接点"` の下に文で並び、接点がなければ見出しごと出ない。
- `users-not-found`: いないユーザー名と、大文字と小文字だけが違うユーザー名は 404 `USER_NOT_FOUND`（題「このユーザー名の人は見つかりません」）。
- `web-users-page`: 画面の `/users/<ユーザー名>` に `heading "<表示名>" [level=1]` と `@<ユーザー名>`、その人のノートのカードの `list`（トップの一覧と同じ項目から、書いた人を除いたもの。続きは `link "次へ"`）。自分のページには「あなたのノートです。…」と、自分の未公開（「未公開」の印。題がなければ下書きの一覧と同じ仮見出しを薄い字で）と非公開のノートも出る。ほかの人のページには、その人の下書きは出ない。いない人は「ページが見つかりません」。無効の人は「利用を終了したユーザー」でユーザー名を出さない。ほかの人のページの `@ユーザー名` の下に `button "フォロー"`（[follows.md](./follows.md) の `web-follows-button`）。
- `web-users-links`: ノートのカードと読む画面の書いた人の名前が `link`（`/url: /users/<ユーザー名>`）。人のページのカードには、書いた人の名前を出さない（ページの上に出ている。ほかの人に引き継がれた「まず読んでほしいノート」にだけ出る）。マイページに `link "自分のノート"`（幅 640px 未満だけ）。
- `users-auth`: トークンなしは 401、スコープのないトークンは 403、`notes:read` で読める。
- `users-match`: 画面のログインだけで `POST /users/match` に `{"entries":["bob","佐藤","x@example.com"]}`（1〜50 件、各 254 文字まで）を送ると、200 で `matches` を送った順に返す。`kind` は `one`（同じ人が 1 人）、`some`（同じ名前が 2 人以上か、一部だけ同じ。`users` が候補）、`none`、`self`。メールアドレスは全部が同じ人だけで、応答の `users` にアドレスは出ない。無効な人は `none`。トークンは 403。
- `users-list`: `GET /users?q=<語>&limit=<1〜20、既定 10>` が 200 で `{"users":[{"id":…,"handle":…,"displayName":…,"disabled":false,"affiliation":…}]}`。指定読者・共同編集者・`@ユーザー名` で呼ぶ人の候補で、表示名かユーザー名に語を含む有効な人を、語と同じ人、語で始まる人の順に先に、同じならユーザー名の文字コードの順。ノートを書いていない人も返し、自分・無効になった人・承認待ちの人は返さない。`q` を省くか `@` だけなら全員から。`authors-list` と同じ正規化に加え、表示名と比べるときだけ双方の空白を除く。`affiliation` は本人が公開している所属（未入力なら空文字）。`email`・`role`・`bio` は返さない。応答に `cache-control: private, no-store`。201 文字以上の `q` と範囲の外の `limit` は 400、トークンなしは 401、スコープのないトークンは 403。`noteId=<id>` を付けると、そのノートを読めるかが `canRead` に入る（管理者の権限は数えない）。自分が読めないノートなら 404 `NOT_FOUND`。
- `authors-list`: `GET /authors?q=<語>&limit=<1〜20、既定 10>` が 200 で `{"authors":[{"id":…,"handle":…,"displayName":…,"disabled":false,"count":…}]}`。表示名かユーザー名に語を含む人（全角と半角、英字の大小とアクセント、アポストロフィの形を区別せず、先頭の `@` は外す。`＠Ｓａｔｏ` でも `sato` を探す。`@` だけなら `{"authors":[]}`）を、`count` の多い順、同じならユーザー名の文字コードの順。`Renee O'Connor` で `Renée O’Connor` が元の表示名で見つかり、同じ名前の別人も別の ID で返る。仮名の濁点は区別し、`カ` で `ガ` は見つからない。`email`・`role` は返さない。応答に `cache-control: private, no-store`。
- `authors-visibility`: 数えるのは読む人に読めるノート（公開ノートと自分のノート。ゴミ箱を除く）だけ。他人の非公開ノートしかない人は返さず、管理者のトークンでも数えない。無効になった人は返さない。
- `authors-validation`: `q` がない・空白だけ・201 文字以上、`limit` が 1〜20 の整数でないと 400。トークンなしは 401、スコープのないトークンは 403。

## How to get to it (user POV)

- API の `GET /api/v1/users/<ユーザー名>`（OpenAPI の `/users/{handle}`）と `GET /api/v1/authors?q=`（OpenAPI の `/authors`）、`GET /api/v1/users?q=`（OpenAPI の `/users`）。
- 画面の `/users/<ユーザー名>`。ノートのカードと読む画面の書いた人の名前、マイページの「自分のノートの一覧（下書きを含む）」から移る。

## Driving it with verify.sh

Preconditions: `$V up` 済み。

- `R=$($V token alice notes:read)`、`$V token bob notes:read`（bob を作る）。
- `$V capture users-get-200 -H "authorization: Bearer $R" http://localhost:18787/api/v1/users/bob` が 200 で `"handle":"bob"`、`"displayName":"検証 bob"`、`"disabled":false`。新規環境では `"email":null`。管理者のトークンでも同じ。bob 本人のトークンでは `"email":"bob@example.com"`。
- `$V capture users-get-404 -H "authorization: Bearer $R" http://localhost:18787/api/v1/users/nobody` が 404 `USER_NOT_FOUND`。`/users/BOB` も 404。
- `$V capture users-get-401 http://localhost:18787/api/v1/users/bob` が 401。

- 書いた人の候補: sato-m（佐藤 美紀、公開 2 件）・sato-r（佐藤 亮、公開 1 件と非公開 1 件）・bob・alice とノートを作る。`T=$($V token carol notes:read)` のあと `$V capture authors-list -G --data-urlencode 'q=佐藤' -H "authorization: Bearer $T" http://localhost:18787/api/v1/authors` が 200 で sato-m（`count` 2）、sato-r（`count` 1。非公開は数えない）の順、`cache-control: private, no-store`。`q=@sato&limit=1` で sato-m だけ。sato-r のトークンで同じ要求をすると sato-r の `count` は 2（自分の非公開も数える）。
- 呼ぶ人の候補: `$V token` で alice・bob・carol を作り（ノートは作らない）、`T=$($V token alice notes:read)` のあと `$V capture users-list -H "authorization: Bearer $T" http://localhost:18787/api/v1/users` が 200 で bob・carol（alice は出ない）、`cache-control: private, no-store`。`?q=@bo` で bob だけ。`$V sql "update users set status = 'disabled' where handle = 'bob'"` のあとは bob が出ない。
- 同姓同名の候補。bob を有効に戻し、bob と carol の表示名を「田中 彩香」、所属をそれぞれ「営業部」「開発部」にする。alice で `GET /users` の `q` に「田中彩香」「田中 彩香」「田中　彩香」を順に渡すと、どれも 2 人とそれぞれの所属を返す。指定読者と共同編集者の追加欄でもユーザー名と所属を見分けられる。該当者がいないときは、名前の一部かユーザー名での再検索を案内する。
- 画面: alice と bob でノート（公開・下書き・非公開）を作り、自分のページ・bob のページ・いない人・カードの名前・マイページのリンクを確かめる。

## Gotchas

- ログインで作った人の表示名はアドレスの `@` の前（bob は「bob」。SSO で氏名が届いた人は氏名）、`$V token` で先に作った人は「検証 <名前>」のまま。
- ユーザーは最初のログインか `$V token` で作られる。一度も作られていない人は 404。
- API は `NODE_ENV=production` で動くので、コードを変えたら `down` して `up` し直さないと古いまま。
