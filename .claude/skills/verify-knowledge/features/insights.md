# 閲覧の集計とマイページの数字

ジョブ処理の `insights.rollup`（10 分ごと）が、日本時間の昨日と今日の閲覧の記録（`note_views`）をノートと日ごとに数え直して `note_daily_stats` に上書きする。`GET /api/v1/me/insights` は、本人の草（人として作った版の数を日ごとに、365 日分）、読者数の推移（今月を含む 12 か月）、引き継いだ件数（`inheritedCount`）、公開したノートごとの読者数・閲覧回数・AI 参照回数・いいね・バックリンクを返す。月ごとの読者数は日ごとのユニーク読者（画面で読んだ人。同じ日にいくつ読んでも 1 人）の合計、ノートごとの読者数はこれまでに読んだ人の数、閲覧回数は同じ人が読み返した分も含めた回数、AI 参照回数はトークン（API・MCP）での取得の記録の数。ノートごとの数は集計のジョブが動くまで増えず、月ごとの数は記録から数えるのですぐに増える。同じ数を出す画面のマイページと、`GET /api/v1/me/years/{year}` の年間ふりかえりの画面は [web-mypage.md](./web-mypage.md)。記録のしかたは [views.md](./views.md)。

## Sub-features

- `insights-rollup`: `insights.rollup` のジョブが、昨日と今日の `note_views` から `note_daily_stats` の行（ノート・日・`readers`・`ai_references`・`first_readers`・`views`）を作る。`first_readers` はその日に画面で読んだ人のうち、前の日までに `web` の記録がない人の数。`readers` はその日に画面（`web`）で読んだ人の数、`views` は `web` の行の `times` の合計、`ai_references` は `api` と `mcp` の行の数。
- `insights-rollup-idempotent`: `last_view_rollup` には最後に成功した回の開始時刻を記録する。失敗したときは時刻が進まない。もう一度動かしても `note_daily_stats` は変わらない。記録が増えてから動かすと、その日の数を置き換える（足し込まない）。
- `insights-rollup-yesterday`: 前の回のあとに記録された昨日の閲覧（日をまたぐ直前の閲覧）は、次の回で昨日の行に入る。2 日前より古い日は数え直さない。
- `insights-retention`: 閲覧の記録は、保存期間を決めないかぎり消さない（決めたときは [usage.md](./usage.md) の `usage-purge`）。何年も前に読んだ人が今日読み直しても、`first_readers` に数えない。
- `insights-purge`: ゴミ箱から完全に消したノートの `note_daily_stats` の行も、完全削除のイベント（`note.purged`）の配信で消える。
- `insights-get`: `GET /me/insights` は 200 で `{"rollupStartedAt":最後に成功した集計の開始時刻または null,"contributions":[{day,count}],"months":[{month,readers,aiReferences}],"notes":[{…一覧と同じノートの見出し（いいねの数は likeCount、コメントの数は commentCount）, readers, readersPending, views, aiReferences, backlinks}]}`。`notes` は本人の公開したことのあるノート（非公開も含む。下書きだけのノートとゴミ箱のノートは除く）を `GET /notes` と同じ並びで、ページ送りせずに返す。`months` は 12 個で、読まれなかった月は 0。
- `insights-note`: `GET /notes/{id}/insights` は持ち主に 200 で `{readers, readersToday, views, aiReferences, likeCount, backlinks}`（`Cache-Control: private, no-store`）。`readers` は `first_readers` の合計（同じ人が何度読んでも 1 人）、`readersToday` は今日の行の分、`views` は `views` の合計。ほかの人・管理者・ゴミ箱のノートは 404、認証なしは 401。`GET /me/notes` の `readers`・`views` と、`GET /me/insights` の `notes` の `readers`・`views` も同じ数。
- `insights-contributions`: `contributions` は人の版（画面で書いて区切った編集セッション、画面での公開）と、画面で書いた削除していないコメントを、版を作った・コメントを書いた日本時間の日ごとに合わせて数える。トークンで書いた AI の版とコメント、削除したコメントは数えない。コメントは書いた人の草に入り、ノートの持ち主の草には入らない。ゴミ箱のノートの版も数える（完全に消すと版ごと消えるので、草から外れる）。
- `insights-own-only`: 返すのは本人の数字だけ。ほかの人のノートの閲覧といいねは含めない。ゴミ箱に移したノートの読まれた数は、完全に消すまでは `months` に残る。
- `insights-year`: `GET /me/years/{year}` は本人の 1 年（日本時間の暦の年）を、200 で `{year, period:{from,to}, notes, inheritedCount, readers, aiReferences, likes, contributions, topNotes, longRead}`（`Cache-Control: private, no-store`）。集計のジョブを待たず、`note_views` と `likes` から数える。`readers` は年をとおした人の数（同じ人がいくつのノートを何日読んでも 1 人）で、`GET /me/insights` の `months` の合計とは違う。`likes` は自分で付けたものを除く。`topNotes` は読んだ人の多い順に 3 件まで、`longRead` はその年より前に作ったノートの 1 件か null。まだ来ていない年は 404、2000〜9999 の整数でなければ 400、何もない年は 0 と空の配列。
- `insights-auth`: 認証なしは 401（`WWW-Authenticate: Bearer`）。読み取りのトークン（`notes:read`）でも 200 で、画面のセッションと同じ中身。

## How to get to it (user POV)

- 画面のログインのセッションか Bearer トークンで `GET /api/v1/me/insights` を呼ぶ。
- 画面のヘッダーのメニューの「マイページ」（`/me`。[web-mypage.md](./web-mypage.md)）。
- 集計は利用者が直接触らない。ノートごとの数には集計が成功すると反映され、月ごとの数には閲覧後すぐに反映される。

## Driving it with verify.sh

Preconditions:

- `$V doctor` がすべて `ok`（ジョブ処理が `insights.rollup` などの定期実行を登録している）。`$V sql "select count(*) from note_daily_stats"` が `0`。
- `SA=$($V login alice)`、`SB=$($V login bob)` でセッションの秘密の値を取る（[auth.md](./auth.md)）。`WA=$($V token alice notes:write)`、`RA=$($V token alice notes:read)`、`WB=$($V token bob notes:write)`、`RB=$($V token bob notes:read)`、`RC=$($V token carol notes:read)`。
- alice の Cookie（`-H "cookie: __Host-knowledge-session=$SA"`）で、公開ノート（A）、非公開ノート（P）、公開しない下書き（D）、あとでゴミ箱に移すノート（E）を作り、D 以外を `POST /notes/<id>/publish`（`if-match: 0`、本文 `{}`）で公開する。画面のセッションで書いて公開すると、人の版になる。`WA` で AI のノート（AI）を作って公開する。`WB` で、本文に A と AI の題を `[[ ]]` で書いた bob のノートを作って公開する（バックリンク）。
- 閲覧といいね: bob の Cookie で A と E に `POST /notes/<id>/views`、alice の Cookie で自分の A（記録されない）と bob のノートに送る。`RB` で A を 2 回、`RC` で A と AI を `GET /notes/<id>?format=none`。bob の Cookie で A と AI に `PUT /notes/<id>/like`。alice の Cookie で E を `DELETE /notes/<id>`。

- **集計の前。** `$V capture insights-before -H "cookie: __Host-knowledge-session=$SA" http://localhost:18787/api/v1/me/insights`。200。`notes` は AI・P・A（`GET /notes?author=alice` と同じ並び）で、どれも `readers` と `aiReferences` が 0（`months` の今月は、記録から数えるのでもう入っている）。`likeCount` は A と AI が 1、`backlinks` も A と AI が 1。`contributions` は `[{"day":"<日本時間の今日>","count":3}]`（A・P・E の公開の版。AI の版と、まだ区切っていない D は数えない）。
- **集計する。** 10 分ごとの定期実行を待つか、`apps/worker` で `DATABASE_URL=postgres://knowledge:knowledge@localhost:15432/knowledge node --input-type=module -e "const {PgBoss}=await import('pg-boss');const b=new PgBoss(process.env.DATABASE_URL);await b.start();console.log(await b.send('insights.rollup',{}));await b.stop()"` でジョブを入れる。表示された ID の `pgboss.job` の `state` が数秒で `completed`。`$V sql "select n.title, s.day, s.readers, s.ai_references from note_daily_stats s join notes n on n.id = s.note_id order by 1"` が、A `1 | 2`、AI `0 | 1`、E `1 | 0`、bob のノート `1 | 0`（どれも日本時間の今日）。
- **数が記録と合う。** もう一度 `GET /me/insights`。各ノートの `readers` と `aiReferences` が、`note_views` から SQL で数えた数（ノートごとの `count(distinct viewer_id) filter (where channel = 'web')` と `count(*) filter (where channel <> 'web')`）と同じ。`months` の最後（今月）は `readers: 1`（A と E を読んだ bob。同じ日にいくつ読んでも 1 人）、`aiReferences: 3`。bob の `GET /me/insights` は bob のノートの数だけ（alice の閲覧 1 件）で、`contributions` は空（bob はトークンでしか書いていない）。
- **冪等。** もう一度ジョブを入れても、`note_daily_stats` の中身が変わらない。
- **昨日の数え直し。** `$V sql "insert into note_views (note_id, owner_id, viewer_id, day, channel) values ('<A>', '<alice の ID>', '<carol の ID>', '<日本時間の昨日>', 'web')"` でジョブを入れると、A に昨日の行（`1 | 0`）ができる。
- **古い記録を残す。** A に、carol の `web` の行を 400 日前の日で入れ、carol の Cookie で今日 A を読んでからジョブを入れる。400 日前の行は残り、A の今日の `first_readers` に carol は入らない。
- **完全削除。** `$V sql "update notes set purge_after = now() - interval '1 second' where id = '<E>'"`、`notes.purge-trash` のジョブを同じやり方で入れ、配信（1 秒おき）で `note.purged` の `dispatched_at` が埋まるのを待つ。E の `note_views` と `note_daily_stats` が 0 行になる。今月の `readers` は、bob が今日 A も読んでいるので、削除の前と変わらない（上の手順のとおりなら、今日の bob と carol、昨日の carol で 3。今日が 1 日なら、昨日は先月に入るので 2）。E の版も消えるので、`contributions` の今日の `count` も 1 減る。
- **認証。** 認証なしの `GET /me/insights` は 401、`content-type: application/problem+json`、`www-authenticate: Bearer`。`-H "authorization: Bearer $RA"` は 200 で、alice の Cookie の応答と同じ中身。
- **年間ふりかえり。** alice の Cookie で `GET /me/years/<日本時間の今年>`。集計のジョブを入れる前でも、`readers` が bob の 1（A と E を読んだが、E はゴミ箱なので A だけ）、`aiReferences` が 3、`likes` が 2、`topNotes` が A の 1 件（`readers: 1`）、`longRead` が null。`$V sql "update notes set created_at = created_at - interval '1 year' where id = '<A>'"` のあとは、`notes` から A が外れ、`longRead` が A になる。去年の `GET` は `notes` が A だけで `readers` が 0。来年は 404、`abc` は 400。
- **定期実行。** `$V sql "select name, state, created_on from pgboss.job where name = 'insights.rollup' order by created_on"` に、手で入れたもののほか、10 分ごとの時刻（UTC の `:00`・`:10`…）に作られた `completed` の行がある。そのあとの `GET /me/insights` に、待つ間の閲覧が入っている。

## Gotchas

- 集計は 10 分ごとなので、閲覧してすぐの `GET /me/insights` の `notes` には出ない（`months` には出る）。確かめるときはジョブを入れる。手で入れたジョブも、ジョブ処理が取り出して本物の処理で動かす（内部の関数を直接呼んでいない）。
- 日は日本時間で決まる。UTC の 15 時（日本時間の 0 時）をまたぐと「昨日」と「今日」が変わる。何日前の日は `$V sql "select (now() at time zone 'Asia/Tokyo')::date - 400"` で DB に計算させる。
- `months` の `readers` は日ごとのユニーク読者の合計なので、同じ人が別の日に読むと 2 と数える。`notes` の `readers` は人の数で、同じ人は 1 と数える。
- 画面のセッションで書いて公開すると、そのとき人の版ができて草に数える。公開しない下書きは、10 分止まると区切りのジョブが人の版にするので、そのあとは草が 1 増える。
- carol は `$V token` だけで作り、トークンでの取得にだけ使う。
