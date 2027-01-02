# 通知（ヘッダーのベルとメール）

ほかの人がノートを初めて公開したら、メールだけで知らせる（`notifications-published`）。自分のノートにコメントやいいねが付いたら、自分のコメントに返信やいいねが付いたら、本文かコメントで `@ユーザー名` で呼ばれたら、ほかの人のノートから自分のノートへリンクされたら、画面のヘッダーのベルとメールで知らせる。コメント・いいねと同じトランザクションでイベント（`comment.posted`・`note.liked`・`comment.liked`。人を呼ぶ本文に編集したときは `comment.edited`）を記録し（リンクとノートの本文のメンションは `note.published`・`note.visibility_changed`・`note.restored` を使う）、1 秒おきの配信で `notifications` の行を作り、1 分ごとの `notifications.send` が SMTP サーバーへ渡す。検証では Mailpit が受け取り、どこにも送らない。

初期の文面の件名は、どの種類も先頭に `[Knowledge] ` が付く（下では省く。本文の 1 行目には付かない）。管理画面で文面を変えた種類は、書いたとおりの件名になる。

## Sub-features

- `notifications-comment`: ほかの人のコメントは、ノートの持ち主に「<名前>さんが「<題>」にコメントしました」。トークン（AI）のコメントは名前に「（AI）」を添える。本文にコメントの引用（先頭 400 字）と `<WEB_ORIGIN>/notes/<id>?comment=<commentId>`。
- `notifications-reply`: 返信は、返信先のコメントを書いた人に「<名前>さんが「<題>」であなたのコメントに返信しました」。持ち主にもコメントとして知らせる（持ち主が返信先を書いた人なら返信の 1 通だけ）。
- `notifications-like`: いいねは、持ち主に「あなたのノート「<題>」にいいねが付きました」。押した人の名前は書かない。同じ人の同じノートへのいいねは、取り消して付け直しても 1 通。メールは付いてから 30 分（`LIKE_MAIL_WAIT_MS`）待ち、その間に同じノートか同じコメントに付いた分を「いいねが 2 件付きました」の 1 通にまとめる。待つ時間はいちばん古いものから数える。読んだいいねは数えない。ベルと一覧には待たずに出る。待たずに確かめるには、`$V sql "update notifications set created_at = created_at - interval '30 minutes' where kind = 'like' and outcome is null"` のあと 1 分待つ。
- `notifications-comment-like`: コメントへのいいねは、コメントを書いた人に「「<題>」へのあなたのコメントにいいねが付きました」。本文にコメントの引用があり、リンクは `/notes/<id>?comment=<commentId>`。種類は `like` のままで `comment_id` が入り、「いいね」の `switch` でノートのいいねと一緒に止まる。一覧では同じコメントに同じ日に付いた分が 1 行（`onComment: true` と `excerpt`）で、ノートへのいいねとは別の行。コメントを削除すると消える。
- `notifications-link`: ほかの人のノートを公開して、そこから自分のノートへ初めてリンクされたら、リンク先の持ち主に「<名前>さんが「<リンク元の題>」から、あなたのノート「<題>」にリンクしました」。本文にリンクを含む一文の引用とリンク元の URL。その人のノートを一度にいくつもリンクしたら 1 通で「あなたのノート 2 件に」とし、題を並べる。公開し直しても知らせ直さず、足したリンクだけを知らせる。
- `notifications-mention-note`: ノートの本文に `@ユーザー名` と書いて公開したら、その人に「<名前>さんが「<題>」であなたにメンションしました」（トークンで書いた版なら「（AI）」を添える）。本文に呼んだ所の一文の引用（人を呼ぶだけの行なら引用なし）とノートの URL（`?comment=<commentId>` は付かない）。下書きに書いただけでは送らない。同じノートからは 1 人 1 回だけで、公開し直しても、外して書き直しても送らず、足した人だけに送る。
- `notifications-mention-comment`: コメントに書いたら、書いたときと、編集で足したとき（`comment.edited`）に、その人に同じ件名。引用はコメントの先頭 400 字で、URL は `?comment=<commentId>` 付き。1 つのコメントから 1 人 1 通だけで、ノートの持ち主にはコメント、返信先を書いた人には返信として届き、メンションでは届かない（編集で足しても増えない）。
- `notifications-quote`: 本文の文を引用したコメント（[comments.md](./comments.md) の `comments-quote`）のメールは、「本文の引用:」と引用した文、「コメント:」とコメントを、それぞれ `> ` で引いて続ける（英語では `From the note:` と `Comment:`。どちらも先頭 400 字）。メールと通知一覧では、長さを縮める前に、引用中の取り消した箇所を Markdown の印（例 `旧~~100円~~ 新200円`）で囲む。引用のないコメントは見出しなしで、コメントだけを引く。`GET /notifications` の `quoteExcerpt` は引用した文の先頭 120 文字（ほかは `null`。外したメンションも `null`）で、ベルと `/notifications` の行ではコメントの先頭の上に `blockquote` で 1 行。
- `notifications-suggestion`: 読者が公開中のノートに修正提案を送ったら（[edit-suggestions.md](./edit-suggestions.md)）、持ち主のベルと一覧に「<名前>さんが「<題>」の修正を提案しました」。押すと `/notes/<id>/edit`。反映・見送り・対応済みにするか、読者が取り下げると一覧から消える。決まったら、送った人に「「<題>」へのあなたの修正提案が下書きに反映されました」か「…は見送られました」「…が対応済みになりました」（だれが決めたかは出さない）。押すと `/notes/<id>`。AI のトークンの案と取り下げでは知らせない。どちらもメールはない。
- `notifications-self`: 自分のノートへの自分のコメント・自分のいいね、自分のコメントへの返信、自分のノートどうしのリンク、自分へのメンションには送らない。無効な人と、そのノートを読めない人（管理者でも、ほかの人の非公開ノート）へのメンションにも送らない。
- `notifications-drop`: 送るときに、受け取る人がノートを読めない（非公開・ゴミ箱）、コメントを消した、リンクやメンションを外した、受け取る人が無効かメールがない、のどれかなら送らず `outcome` を `dropped` にする。作ってから 24 時間を過ぎたら `expired` にする。
- `notifications-published`: ほかの人がノートを初めて公開ノートとして公開したら（非公開で公開したあとに公開ノートにしたときも）、有効な人に「<持ち主>さんが「<題>」を公開しました」。本文に書き出しの引用と `/notes/<id>`。`/settings` の `combobox "新しいノート"`（すべて・フォロー中・受け取らない。`PATCH /me` の `notificationMails.published` の `all`・`following`・`off`、初めは `all`）で選ぶ。公開し直し・非公開からの戻しでは送らない。持ち主・書いた人・その人かタグをミュートしている人と、同じノートのメンションかリンクのメールが届く人には行を作らない。`kind` は `published` で、ベル・`GET /notifications`・`GET /notifications/count` には出ない。イベントは `note.first_shared`。送る直前にも、いまの受け取り方・持ち主とタグのフォロー・ミュートで確かめ直し、もう受け取らないなら送らず `outcome` を `mail_off` にする（多くの人が続けて公開すると、送るまでに時間がかかるため）。
- `notifications-mail-off`: `/settings` の `region "メール通知"` の 8 つの `switch`（自分のノートへのコメント・自分のコメントへの返信・自分へのメンション・読める人への指定・共同編集者への追加・自分のノートやコメントへのいいね・自分のノートへのリンク・週次のお知らせ（月曜の朝）。`PATCH /me` の `notificationMails`）で種類ごとに止める。切り替えると、その種類の名前の横に「保存しました」。通知の 7 種類は、送らず `outcome` を `mail_off` にし、ベルの一覧には出る。週次のお知らせは、送らず `weekly_mails` を `skipped` にし、ベルには初めから出ない。どのメールの終わりにも `<WEB_ORIGIN>/settings#notification-mails`。
- `notifications-muted-note`: 受け取る人がミュートしているノート（[follows.md](./follows.md) の `follows-mute-note`）の通知は、どの種類も（リンクはリンク元のノートで見る）`GET /notifications`・`GET /notifications/count` とベルに出ず、メールも送らず `outcome` を `mail_off` にする。行は作るので、解除すると一覧に戻る（送らなかったメールはあとから送らない）。ミュートしたノートの通知が何件あっても、ほかの通知を 1 ページやベルの数から押し出さない。フォロー中の新着にも数えない。ミュートしたノートを引き継いで自分のノートになると、ミュートは効かず、通知もメールも届く（`GET /notes/{id}` の `muted` は `false`、`GET /me/follows` にも出ない。持ち主でなくなると、また効く）。
- `notifications-already-read`: 送る前に通知を開いて既読になった通知は、送らず `outcome` を `read` にする。
- `notifications-retry`: SMTP サーバーが受け取らなければ `outcome` は空のまま残り、次の回に送り直す。ジョブ処理のログに「通知 <id> のメールを送れなかった」。
- `notifications-weekly`: 日本時間の月曜 9 時から 24 時までに、先週（月曜から日曜）だれかが画面で読んだノートの持ち主へ「先週、あなたのノートは N 人に読まれました」を 1 通だけ送る。本文にノートの題・人数・URL を多い順に 5 件まで（残りは「ほか N 件」）とマイページの URL。結果は `weekly_mails`（1 人 1 行）の `sent`・`skipped`（止めている・無効・ゴミ箱だけ）・`failed`（次の回に送り直す）。ベルには出ない。

- `notifications-bell`: ヘッダーのベルに、未読数の赤い印（99 を超えたら 99+）。押すと新しい 8 行と「すべて既読にする」「すべての通知を見る」。開いても数と未読の太字と青い点は残る。ログインしていなければ出さない。`/notifications` の「すべて既読にする」は続きのページにもあり、先頭のページの通知まで既読になる。
- `notifications-list`: `GET /notifications` と `/notifications` のページ。新しい順で、同じノートに同じ日（日本時間）に付いたいいねは 1 行。読めないノートと消したコメントの通知は、一覧にも `GET /notifications/count` にも出ない。`outcome` が `dropped` の行も出ない（`expired` は出る）。メンションの行（`kind: mention`）は「<名前>さんが「<題>」であなたにメンションしました」と `excerpt` で、`onComment` が true なら `/notes/<id>?comment=<commentId>`、false なら `/notes/<id>` へ移る。あとで外したメンションの行は残り、`excerpt` が空になる。
- `notifications-follow-news`: フォローしているタグと人のノートがフィードに流れたら、一覧に「フォロー中の新着が N 件」の 1 行（内訳つき。押すと `/?list=following`）。`GET /notifications` の `followed`（続きのページと、なければ null）と `GET /notifications/count` の `followed`。数（`unseen` と `unread`）には足さず、数がないときだけベルに青い点で、ボタンの名前は `通知（フォロー中の新着あり）`。「フォロー中」を開くか「すべて既読にする」と行が消える。`notifications` の行は作らず、位置は `follow_news_positions`。
- `notifications-read`: 通知を押すと、その行が既読になり（`read_at`）、移った先で 1 秒以上画面に出たほかのコメントの通知も既読になる。同じノートに質問が 23 件あるとき、最新の通知からその発言へ移る。戻って「未読のみ」と「コメント・返信のみ」を選ぶと、画面に出なかったコメントの通知だけが、続きのページを含めて残る。
- `notifications-seen-comments`: ノートを開いて、名前と日時の行が 1 秒見え続けたほかの人のコメントと返信は、`POST /notifications/read` の `commentIds` でまとめて既読になり、ベルの数も減る。書かれて 5 分たたないコメントは、通知ができるよう 5 秒待ってから送る。編集されたコメントは、見えたらもう一度送る。スクロールで通り過ぎただけのもの、開いたあとに付いたコメント、コメントへのいいね、別のノートの通知は未読のまま残る。

## How to get to it (user POV)

ベルと一覧で、コメント・返信・メンション・コメントへのいいねのリンク名には、抜粋（あれば）と日時が入る。同じ人が同じノートに書いた「南館」「東館」の通知をリンクだけで区別でき、順に読んでも日時を二度読まない。

- 画面はヘッダーの `button "通知（未読 N 件）"`（なければ `"通知"`）と、そこから開く `/notifications`。
- 反応する人は、画面か API でコメント・返信・いいねをするだけ。メールはログインに使うメールアドレス（`users.email`）に届く。
- 運用する人は、メールの設定（管理画面か `SMTP_URL`・`MAIL_FROM`）と、ジョブ処理の `WEB_ORIGIN`・`SETTINGS_SECRET` を設定する。メールの設定がなければ送らない（通知は残り、設定してから 24 時間以内のものを送る）。

## Driving it with verify.sh

Preconditions:

- `$V doctor` がすべて `ok`。`$V sql "select count(*) from notifications"` が `0`。`curl -s http://localhost:18025/api/v1/messages` の `total` が `0`。
- 宛先は `<名前>@example.com`（`$V token` で作った人も `$V login` した人も同じ）。Mailpit にはログインのコードのメールも届くので、題で見分ける。
- `W=$($V token alice notes:write)` でノートを作って公開する（[comments.md](./comments.md) の前提と同じ）。

- **コメントと返信。** bob のセッション（`-b /tmp/bob.jar -H 'origin: http://localhost:18787'`）で `POST /notes/<id>/comments`、alice のセッションでその `parentId` に返信、`B=$($V token bob notes:write)` で AI のコメント。1 分ほど待って `$V sql "select kind, (select handle from users where id = recipient_id), (select handle from users where id = actor_id), outcome from notifications order by created_at"`。`comment | alice | bob | sent`、`reply | bob | alice | sent`、`comment | alice | bob | sent`（AI）。
- **いいね。** bob のセッションで `PUT`・`DELETE`・`PUT /notes/<id>/like`。`outbox_events` に `note.liked` が 2 行、`notifications` の `like` は 1 行。
- **リンク。** alice のノート 2 つを公開し、bob のトークンで本文に `[[題]]` で両方へリンクしたノートを作って公開する。`$V sql "select kind, cardinality(linked_note_ids), outcome from notifications where kind = 'link'"` が `link | 2 |` の 1 行。同じノートを公開し直しても 1 行のまま。
- **ノートの本文のメンション。** `$V token bob notes:write` で bob を作っておき、alice で本文に `見積もりは@bobさんに相談する。` と書いたノートを作る。公開する前は `$V sql "select count(*) from note_mentions"` が 0。公開して数秒で `$V sql "select kind, (select handle from users where id = recipient_id), comment_id is null, outcome from notifications where kind = 'mention'"` が `mention | bob | t |` の 1 行、1 分ほどでメールに `> 見積もりは@bobさんに相談する。`。公開し直しても、`@bob` を外して公開し、書き直して公開しても 1 行のまま。`@carol`（作っておく）を足して公開すると carol の行だけが増える。
- **コメントのメンション。** alice のノートに bob のセッションで `{"body":"@alice と @carol さん、確認をお願いします"}` を `POST`。alice は `comment`、carol は `mention` で 1 行ずつ。`{"body":"確認をお願いします"}` と書いたコメントを `PATCH` で `{"body":"@carol さん、確認をお願いします"}` にすると、`$V sql "select type from outbox_events where type = 'comment.edited'"` が 1 行で、carol に `mention` が 1 行増える。もう一度 `PATCH` してもそのコメントからは増えない。
- **外したメンション。** 送る前（`outcome` が空の間）に `@carol` を外す編集をすると、次の回で `dropped` になり、一覧にも出ない。送ったあとに外すと行は残り、carol の `GET /notifications` の `excerpt` が空。
- **届いたメール。** `curl -s http://localhost:18025/api/v1/messages` で一覧、`curl -s http://localhost:18025/api/v1/message/<ID>` の `Subject`・`Text`・`To`。差出人は `Knowledge <knowledge@example.com>`、URL は `http://localhost:13000/notes/<id>?via=mail`（コメントへのリンクは `?comment=<commentId>&via=mail`）。どのメールの URL にも `via=mail` が付き、だれ宛てかを見分ける値は付かない（[usage.md](./usage.md) の `usage-visit`）。
- **メールのオン・オフ。** alice の画面で `/settings` の `switch "自分のノートやコメントへのいいね"` を切ると、読み込み直してもオフのまま。bob がいいねとコメントを付け、いいねを 30 分前に付いたことにして（`notifications-like`）1 分待つと、Mailpit に届くのはコメントだけで、`$V sql "select kind, outcome from notifications order by created_at"` は `like | mail_off`・`comment | sent`。ベルには両方並ぶ。
- **ミュートしたノート。** bob のノートで alice がコメントし、alice がそのノートを `PUT /notes/<id>/mute`（alice の画面のセッションか `notes:write` のトークン）してから、bob が alice のコメントに返信する。alice の `GET /notifications` に出ず、1 分待つと `outcome` が `mail_off` で Mailpit に届かない。`DELETE /notes/<id>/mute` すると一覧に出て、メールは届かないまま。
- **ベルと一覧。** `curl -s -H "authorization: Bearer $W" http://localhost:18787/api/v1/notifications/count` の `unread` が未読の行の数。alice で画面にログインして `button "通知（未読 N 件）"` を押すと行が並び、未読数が残り、`$V sql "select seen_at is not null, read_at is not null from notifications"` が `t | f`。行を押してノートを開くと、押した行と、開いた画面に 1 秒以上出ていたコメントの行が `t | t`。`$V sql "update notifications set seen_at = null, read_at = null"` で初めに戻す。
- **フォロー中の新着。** bob がタグ `react` をフォローしてから、alice が `react` の付いた 100 文字以上のノートを公開する。数秒後、bob の `GET /notifications/count` が `{"unseen":0,"unread":0,"followed":true}`。bob の画面でベルを押すと「フォロー中の新着が 1 件」・「react 1 件」、点が消えて `$V sql "select seen_seq, read_seq from follow_news_positions"` の `seen_seq` だけが進む。行を押すと「フォロー中」が開いて `read_seq` も進み、次に開いたベルには行がない。
- **週次のお知らせ。** 月曜でなければ、ジョブ処理だけを月曜の時計で動かす。`.verify/run/worker.pid` のグループを止め、`Date` を直前の月曜の日本時間 10 時までずらす `fake-date.mjs`（`const shift = …; const D = Date; globalThis.Date = class extends D { constructor(...a) { a.length ? super(...a) : super(D.now() + shift); } static now() { return D.now() + shift; } }`）を `NODE_OPTIONS="--import <その絶対パス>"` で読ませて、`verify.sh` の `worker` と同じ環境変数で起動し直す。`note_views` にその前の週の行を書き、`$V sql "insert into pgboss.job (name, policy) values ('notifications.send-weekly', 'exclusive')"` で動かすと、数秒で `weekly_mails` が `sent` になり、Mailpit に届く。もう一度動かしても増えない。
- **新しいノート。** `$V token carol` で carol を、`$V login` で bob を作り、bob の `PATCH /me` で `{"notificationMails":{"published":"following"}}`。alice がノートを公開すると、数秒で `$V sql "select (select handle from users where id = recipient_id), outcome from notifications where kind = 'published'"` が carol の 1 行だけ。bob が alice をフォローしてから alice が別のノートを公開すると bob の行もできる。1 分ほどで Mailpit に届く。同じノートを書き直して公開しても、非公開にして戻しても増えない。送る直前の確かめ直しは、送る時刻と競うので手では確かめず、`packages/core/src/usecases/notifications.test.ts` で確かめる。
- **送り直し。** `$V sql "update notifications set outcome = null, finished_at = null"` で送ったことを消して 1 分待つと、同じメールがもう 1 通ずつ届く（送ってから記録するまでに止まったときと同じ）。

## Gotchas

- 反応からメールまで最長で 1 分ほどかかる（通知は数秒でできるが、送るのは 1 分ごと）。1 分待たずに「届かない」と判断しない。
- ベルの数は、開いている画面では 1 分ごとか、タブに戻ったときに変わる。すぐ見るには読み込み直す。
- Mailpit はコンテナを止めるとメールが消える。`$V down` のあとは空から。
- `$V sql` の `notifications` には本文も宛先もない。中身は送るときに作るので、Mailpit で見る。
