# フォロー

タグと人を本人だけのフォローかミュートに登録し、そのノートをトップの「フォロー中」に、短いメモや小さな直しも含めて公開の新しい順に並べる。`PUT` / `DELETE /tags/<タグ>/follow` と `/users/<ユーザー名>/follow` でフォローする・やめ、`/mute` でミュートする・やめる。ノートは `PUT` / `DELETE /notes/<id>/mute` でミュートだけできる（フォローはない）。`GET /me/follows` で自分のフォローとミュート、`GET /me/follows/notes` でフォロー中のノートを読む。画面はタグのページと人のページの「フォロー」「ミュート」と、設定の「フォローとミュート」（`/settings#follows`）と、トップの「フォロー中」（`/?list=following`）と、ほかの人のノートの「ミュート」（トップのカードと読む画面）。

## Sub-features

- `follows-tag`: `PUT /tags/<タグ>/follow` は 200 `{"following":true}`、`DELETE` は 200 `{"following":false}`。何度送っても同じ。鍵で残すので、表記が違っても同じフォロー（`CSV` のフォローを `csv` でやめられる）。`GET /me/follows` には `GET /tags` と同じ表記で出し、まだノートのないタグだけは送った表記で出す。ノートのないタグもフォローできる（他人の非公開ノートのタグがあるかを漏らさない）。`/` を含むタグは `%2F` で送る（`ci%2Fcd`）。空白だけ・長すぎるタグは 400。
- `follows-user`: `PUT /users/<ユーザー名>/follow` は 200 `{"following":true}`、`DELETE` は `false`。いないユーザー名は 404 `USER_NOT_FOUND`。自分と無効の人へのフォローは 422 `CANNOT_FOLLOW`。やめる方は無効の人にもできる。
- `follows-list`: `GET /me/follows` は `{"tags":[{"name":…,"followedAt":…}],"mutedTags":[{"name":…,"mutedAt":…}],"authors":[{"id":…,"handle":…,"displayName":…,"disabled":…,"followedAt":…}],"mutedAuthors":[{…,"mutedAt":…}],"mutedNotes":[{"id":…,"title":…,"author":{…},"mutedAt":…}]}`。それぞれフォロー・ミュートした新しい順。人はいまの名前と状態で返す。ノートはいまの題で返し、いま読めないもの（非公開・ゴミ箱）は除く（公開に戻ると、ミュートしたまままた並ぶ）。`cache-control: private, no-store`。
- `follows-notes`: `GET /me/follows/notes?limit=&cursor=` は `{"items":[{"note":…,"reasons":{"author":true|false,"tags":["csv"]}}],"nextCursor":…}`。並びと範囲は「すべての更新」（`GET /notes`）と同じで、フィードに流れない短いメモや小さな直しも並ぶ。人とタグの両方に当たるノートも 1 回だけで、`reasons` に両方が入る。壊れた `cursor` は 400。`no-store`。
- `follows-read-time`: 当たるかは読むたびに決める。やめた・非公開にされた・ゴミ箱に移された・タグを外して公開し直された・書いた人が無効になったノートは次の読み込みから出ない（無効の人のノートも、フォローしたタグに当たれば出る）。フォローの行は消さない。
- `follows-mute`: `PUT /tags/<タグ>/mute` は 200 `{"muted":true}`、`DELETE` は `false`。フォローしているタグなら入れ替わる（`tag_follows` の同じ行の `muted` が変わる。逆も同じ）。`GET /me/follows` の `mutedTags`。そのタグが付いたほかの人のノートは、`GET /me/follows/notes`・ベルの新着と、`?muted=hide` を付けた `GET /notes`・`/feed` から消える。自分のノート・検索・`?tag=`・`muted` を付けない一覧には残る。
- `follows-mute-user`: `PUT /users/<ユーザー名>/mute` は 200 `{"muted":true}`、`DELETE` は `false`。フォローしている人なら入れ替わる（`author_follows` の同じ行の `muted` が変わる。逆も同じ）。いないユーザー名は 404 `USER_NOT_FOUND`、自分と無効の人は 422 `CANNOT_MUTE`（やめる方は無効の人にもできる）。`GET /me/follows` の `mutedAuthors`。その人のノートは、フォローしたタグが付いていても、`follows-mute` と同じ所から消える（ミュートしたあとに無効になっても消えたまま）。検索・`?author=`・`?tag=`・`muted` を付けない一覧・その人からの自分宛ての通知・コメントには残る。
- `follows-mute-note`: `PUT /notes/<id>/mute` は 200 `{"muted":true}`、`DELETE` は `false`。何度送っても同じ（`note_mutes` は 1 行で、`created_at` も最初のまま）。自分のノートは 422 `CANNOT_MUTE`、ないノートと読めないノートはどちらも 404 `NOT_FOUND`。`GET /notes/<id>` の `muted`。そのノートだけが、書いた人とタグをフォローしていても、`follows-mute` と同じ所から消える。検索・`?author=`・`?tag=`・`muted` を付けない一覧・ブックマークには残り、開けば読める。そのノートについての自分宛ての通知も消える（[notifications.md](./notifications.md) の `notifications-muted-note`）。完全に削除すると `note_mutes` の行も消える。
- `follows-private`: フォローとミュートは本人だけのもの。`GET /users/<ユーザー名>` にフォロー・ミュートの数や人は出ず、書いた人が読む `GET /notes/<id>` の `muted` は書いた人自身のもの（いつも `false`）で、フォローでもミュートでも通知（`notifications`）もアウトボックスのイベントも作らない。本人のベルに出す新着は [notifications.md](./notifications.md) の `notifications-follow-news`。
- `follows-auth`: トークンなしは 401。`PUT` / `DELETE` は `notes:write`、読むのは `notes:read`。MCP では `list_follows` と `list_followed_notes`、変えるのは `change_tag_follow`・`change_user_follow`、ノートのミュートは `mark_note`。
- `web-follows-button`: `/tags/<タグ>` の見出しの下と、ほかの人の `/users/<ユーザー名>` の `@ユーザー名` の下に `button "フォロー"`（アイコンは +、フォロー中は ✓ と `aria-pressed`）。ボタンの説明は `aria-describedby` にある。ノートでは「書いた人」（引き継いだときは今の担当）の欄で、ほかの人をフォローできる。ここには「ミュート」はなく、ミュート中の人をフォローするとミュートが解除されることを先に知らせる。タグと人のページでは、フォロー中はミュートするとフォローが外れること、ミュート中は「フォロー」でミュートが解除されることも、ボタンの説明に入る（画面には出さない）。切り替えると解除した設定も知らせる。ミュートだけを解除したあとも「フォロー」で再開できる。押すと `status`「フォローしました」と `link "「フォロー中」を見る"`（`/url: /?list=following`）、やめると「フォローを解除しました」。自分のページと、フォローもミュートもしていない無効の人のページには出ない。無効の人のページには、いましている方のボタンだけが出る。
- `web-follows-mute`: `/tags/<タグ>` とほかの人の `/users/<ユーザー名>` の「フォロー」の隣に `button "ミュート"`（ミュート中は ✓ と `aria-pressed`、「フォロー」は外れる）。押すと `status`「ミュートしました。このタグのノートは、トップと新着通知に表示されません。検索とこのページには表示されます。」（人のページでは「この人のノートは、…」）。人のページでは、知らせが出てもボタンの位置が次の行に落ちない。トップの 4 つの一覧の終わりに「ミュート中のノート・人・タグは表示していません」（ノート・人・タグのどれか 1 つでもミュートしていれば出る）と `link "ミュートを見る"`（`/url: /settings?follows=muted#follows`）。設定での解除は `web-follows-settings`。
- `web-follows-mute-note-card`: トップの 4 つの一覧（すべての更新・未読・フィード・フォロー中）の、ほかの人のノートのカードの右下、ブックマークの左に `button "「<題>」をミュート"`（アイコンだけ）。自分のノートと、検索・タグ・人のページ・ブックマークの一覧のカードには出ない。押すと、カードがその場で `status`「「<題>」をミュートしました」と `button "元に戻す"` の 1 行に替わり、フォーカスは「元に戻す」に移る。押すとカードに戻り、フォーカスは題のリンクに移る。フィードに同じノートが何度も並んでいればすべて替わる。画面は読み直さないので、再読み込みすると行ごと消える。送れなければカードのまま、ボタンの下に `alert`。
- `web-follows-mute-note-page`: ほかの人のノートの読む画面の、題の下の「履歴」「Markdown」の隣に `button "ミュート"`。押すと `button "ミュート中"`（✓ と `aria-pressed`）と、並びの下に `status`「ミュートしました。このノートはトップに表示されず、コメントなどの通知も届きません。検索には表示されます。」。もう一度押すと「ミュートを解除しました」。自分のノートには出ない。ベルの数もその場で変わる。
- `web-follows-settings`: `/settings` の `region "フォローとミュート"`。何もしていなくても説明・`searchbox "人やタグを検索"`・`tab "フォロー中 <件数>"`・`tab "ミュート中 <件数>"` が出る。並びは人・タグ・ミュートしたノートを混ぜて新しい順で、10 行を超えると `button "すべて表示（<行数> 件）"`。行のボタンの名前は `「<タグ>」をフォロー`・`「<タグ>」をミュート`・`「<タグ>」のフォローを解除`・`「<タグ>」のミュートを解除`、人は `<表示名> をフォロー`・`<表示名> をミュート`・`<表示名> のフォローを解除`・`<表示名> のミュートを解除`、ノートは `「<題>」のミュートを解除`・`「<題>」をミュート`。ノートの行は題が読む画面へのリンクで、下に書いた人の名前（題がなければ「無題」）。解除したノートに「フォロー」は出ない。検索はノートを探さない。無効の人は「利用を終了したユーザー」と出て、解除すると「フォローを解除しました」か「ミュートを解除しました」だけが残る。解除すると行は残ってボタンが戻り、タブの件数は減る（再読み込みで行が消える）。解除した人やタグをもう一方にすると、そのタブの先頭へ移る。検索語を入れるとタブの代わりに `heading "人"`・`heading "タグ"` の下に結果が並び、`status` に「検索中…」「<件数> 件を表示しています」「「<検索語>」に一致する人とタグはありません。」。ノートを書いたことのない人も出て、自分と無効の人は出ない。
- `web-follows-home`: トップの `link "フォロー中"`（`/url: /?list=following`）で `region "フォロー中"`。一覧の上に「フォローしているもの」（タグと人のリンク。押した先でやめられる）。カードのメタの下に `list "「フォロー中」に表示されている理由"`（`link "タグ「csv」をフォロー"`・`link "<表示名> をフォロー"`）。何もフォローしていなければ「今はフォローしている人やタグがありません。…」と `link "設定の「フォローとミュート」で人を探す"`（`/settings#follows`）、 `link "タグを探す"`（`/url: /tags`）、フォローしているのに 0 件なら「フォローしたタグと人のノートはまだありません。」。続きは `link "フォロー中の続きを表示"`（`/url: /?list=following&following=…`）。

## How to get to it (user POV)

- トップの「フォロー中」。何もフォローしていなければ「タグを探す」からタグの一覧へ。
- タグのページ（`/tags/<タグ>`）と人のページ（`/users/<ユーザー名>`）の「フォロー」「ミュート」。
- トップのほかの人のノートのカードと、ほかの人のノートの読む画面の「ミュート」。
- 設定（`/settings#follows`）の「フォローとミュート」で、人かタグを検索して「フォロー」「ミュート」。
- Bearer トークンか画面のセッションで `PUT` / `DELETE /api/v1/tags/<タグ>/follow`・`/api/v1/users/<ユーザー名>/follow`（ミュートは `/mute`）、`PUT` / `DELETE /api/v1/notes/<id>/mute`、`GET /api/v1/me/follows`・`/api/v1/me/follows/notes`。

## Driving it with verify.sh

Preconditions:

- `$V doctor` がすべて `ok`。`$V sql "select count(*) from tag_follows"` と `author_follows`・`note_mutes` が `0`。
- `SA=$($V login alice)` など、ログインのセッションを人ごとに作る（画面と API の両方に使える。`cookie: __Host-knowledge-session=$SA`）。alice がタグ `csv` のノートと、タグのない短いメモを公開する。

- **まとめて確かめる。** API のフォロー・やめる、`reasons` と重ならないこと、フィードに出ない短いメモ、dave の空の状態から「タグを探す」→ `csv` →「フォロー」、bob の「フォロー中」、やめる・非公開・無効・タグを外す、人のページのボタン、通知とイベントがないことを順に確かめる。
- **タグをフォロー。** `$V capture follows-tag -X PUT -H "cookie: __Host-knowledge-session=$SB" http://localhost:18787/api/v1/tags/CSV/follow`。200 `{"following":true}`。`$V sql "select tag, name from tag_follows"` が `csv|CSV`（照合に使う鍵と、送った表記）。
- **フォロー中のノート。** `$V capture follows-notes -H "cookie: __Host-knowledge-session=$SB" http://localhost:18787/api/v1/me/follows/notes`。alice の `csv` のノートに `"reasons":{"author":false,"tags":["csv"]}`。alice もフォローすると同じノートが 1 回だけで `author: true`、短いメモも並ぶ。
- **ノートをミュート。** `$V capture follows-mute-note -X PUT -H "cookie: __Host-knowledge-session=$SB" -H 'origin: http://localhost:18787' http://localhost:18787/api/v1/notes/<alice のノートの id>/mute`。200 `{"muted":true}`。`GET /notes?muted=hide` から消え、`GET /notes` には残る。alice が `PUT /notes/<id>/visibility` で非公開にすると bob の `GET /me/follows` の `mutedNotes` が空になり、公開に戻すとまた並ぶ。

## Gotchas

- 無効の人へのフォローとミュートは 422 になるので、無効の人の行は `$V sql` で直接入れるか、フォローしてから無効にする（管理の `PATCH /admin/users/{id}`、または `$V sql "update users set status = 'disabled' where handle = 'carol'"`）。
- 「フォロー中」は読むたびに決めるので、`tag_follows` / `author_follows` の行が残っていても出ないことがある（やめたのではなく、ノートや人の状態で外れている）。
- ボタンを押したあとは画面を読み直す（`router.refresh()`。トップのカードの「ミュート」だけは、「元に戻す」を残すため読み直さない）。前の画面が残るので、Playwright では `main:visible` で読む。
- 前の画面が残るので、ノートのミュートの状態は、タブの中で覚えた状態（`apps/web/lib/note-mutes.ts`）からも出る。読む画面でミュートしてトップに戻ると、カードは「ミュートしました」の 1 行に替わっている。ほかのタブで変えた分は、読み込み直すまで出ない。
