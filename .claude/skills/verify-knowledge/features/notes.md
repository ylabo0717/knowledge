# ノート

AI エージェントやスクリプトが、API トークン（`Authorization: Bearer <トークン>`）で Markdown のノートを作り、下書きを読み、更新し、公開する。作成と更新は本人だけの下書きを書き換え、`POST /notes/{id}/publish`（「公開する」）を呼ぶまでほかの人には見えない。トークン経由の書き込みは AI が書いたものとして、作成でも更新でもトークン付きの AI の版が 1 つ増える。更新と公開は `If-Match` に直前に取得したバージョン番号を付け、食い違えば 409。トークンがないか使えなければ 401、スコープが足りなければ 403。一覧は、公開した公開ノートと自分のノート（未公開・非公開を含む）を公開日時（未公開なら更新日時）の新しい順に、本文なしで返し、持ち主のユーザー名・タグ・更新日時で絞り込み、`nextCursor` で続きを読む。

## Sub-features

- `notes-markdown`: `GET /notes/<id>.md` は公開中の版の Markdown の原文だけを `text/markdown; charset=utf-8` で返す（下書きは返さない）。読める範囲は `GET /notes/<id>` と同じで、読めなければ 404 `NOT_FOUND`、認証なしは 401。トークンでの取得は AI 参照として記録する。読む画面の `link "Markdown"` から開ける。
- `notes-zip`: 管理者セッションの `GET /notes.zip` は全員の公開版の Markdown だけを返す。本人のセッションの `POST /me/notes.zip` は自分の下書きを優先し、ノートごとに README.md と閲覧できる添付をまとめる。どちらも API トークンは使えない。
- `notes-create`: `POST /notes` でノートを作る。`notes:draft`（`notes:write` も含む）が要る。成功は 201 で下書き（`id`・`title`・`tags`・`emoji`・`aiGenerated`・`markdown`・`visibility`・`version`・`publishedRevision: null`・`hasUnpublishedChanges: true`・`updatedAt`）を返す。公開範囲の既定は `public`。`emoji` は絵文字 1 文字（つないだ絵文字・肌の色を添えた絵文字・国旗・囲み数字も 1 文字）か `null` で、ふつうの文字や 2 文字以上、絵文字の後ろに結合文字やタグ文字を付けたもの、異体字の印のない `©`・`▶` は 400（Unicode が推奨する絵文字＝RGI のちょうど 1 つだけ通す）。
- `notes-create-daily`: `POST /notes` に `dailyDate`（例 `2026-12-22`）を付けて「今日のメモ」を作る。同じ人が同じ日を別の `Idempotency-Key` で指定すると 409 `CONFLICT` で、`data.current` に先に作った下書きが入る。ゴミ箱に移すか、ほかの人に引き継ぐと、日付との対応が外れる。ゴミ箱から戻しても対応は戻らず、同じ日のメモを作り直せる。いずれも統計には最初の持ち主の利用日が残る。
- `notes-create-idempotency`: `POST /notes` に `Idempotency-Key` ヘッダー（空白を除く ASCII の 1〜255 文字）を付けると、同じ人が同じ値で同じ中身（既定値を当てたあとの `title`・`tags`・`emoji`・`markdown`・`visibility` と、送ったときだけ `aiGenerated`・`dailyDate`）を送り直しても 201 で先のノートのいまの下書きを返し、ノートも版もイベントも増えない。中身が違えば 422 `IDEMPOTENCY_KEY_REUSED`。ほかの人は同じ値でも別に作れる。形の正しくない値は 400。期限はない。
- `notes-draft`: `GET /notes/{id}/draft` で下書きを読む。持ち主と共同編集者には指定読者 `readers` と共同編集者 `coEditors` も返し、ほかの人は 404。
- `notes-publish`: `POST /notes/{id}/publish` で、いまの下書きを公開中の版にする。`notes:write` と `If-Match` が要り、`Content-Type: application/json` で確認した公開先を送る（本文のない POST はフォームの送信として 403）。成功は 200 で下書きを返し、`publishedRevision` が版の番号、`hasUnpublishedChanges: false`。バージョン番号は上がらない。公開中の版と同じなら何もせず 200。タグ・リンク・`note_changes`・`outbox_events` の `note.published` は公開のときに書く。
- `notes-publish-target`: 公開の本文で、変更前の公開先を `If-Match` と一緒に照合する。下書きの `visibility` と `publishedRevision`（未公開なら `null`）は必須で、省くと 400 `BAD_REQUEST`。`readers` と `coEditors` は、それぞれ指定読者と共同編集者の全員の `handle` を順不同で送る。兼任者は両方に入れ、誰もいなければ `[]`。`readers` の省略は `[]` と同じ。`coEditors` を省くと共同編集者は照合しない。MCP の `publish_note` も同じ値を渡す。
  - 公開範囲・指定読者・照合する共同編集者・公開中の版のどれかが違えば、初回の公開でも 409 `PUBLISH_TARGET_CHANGED`（`application/problem+json`、`data.current` にいまの下書き）。共同編集者を追加したあとに `"coEditors":[]` を送っても同じ。`notes.published_revision_id` も `outbox_events` も変わらない。`If-Match` も違えば先に 409 `CONFLICT`。
  - 持ち主は REST の本文に `"audience":{"visibility":"restricted","readers":["bob"]}` のように変更後の公開先を付けられる。公開と同じトランザクションで反映し、公開を断ったときや、公開中の版と同じで何もしないときは変えない。共同編集者が `audience` を送ると 403。いない人・無効な人・承認待ちの人を選ぶと 404 `READERS_NOT_FOUND` で `data.handles` にその人のユーザー名が入る。
  - `PUT /notes/{id}/visibility` も本文の `publishedRevision` が必須で、違えば範囲を変えずに同じ 409 `PUBLISH_TARGET_CHANGED`（同じ範囲を送っても）。読む画面は出している公開中の版の番号を送り、409 なら案内を出して読み直す。
- `notes-secrets`: 下書きの応答の `secrets` は `{ findings, complete }`。`findings` にタイトル・タグ・本文で見つけた秘密情報（Gitleaks の既定のルール）の `ruleId`・`description`・`place`（`title`・`tags`・`body`）・`revision`（以前の版で見つけたならその番号、いまの内容なら null）・`line`・`excerpt`（値は先頭 4 文字のあと `****`）、`complete` に調べきったか（頼まれてから 3 秒で打ち切る。前の検査を待つ時間も含む）。保存は止めない。調べきれなかった（`complete: false`）ときも、見つかったときと同じに公開を止める。公開で見つかれば、トークンは `confirmSecrets: true` を付けても 422 `SECRETS_REFUSED`、Cookie の人は 422 `SECRETS_FOUND` で、`{"confirmSecrets":true}` を送れば公開する。`data.secrets` に同じ一覧。公開と一緒に `audience` で公開ノートにするなら、以前全員に見せた版（`visibility-secrets`）も調べて足す。
- `notes-too-complex`: 本文の変換（HTML とタグ）は公開するときだけ、別のスレッドで動く（60 秒か、スレッドのヒープが 2 GB か、変換した HTML が 32 Mi 文字を超えると打ち切る。NODE_OPTIONS に `--max-old-space-size` があるとヒープの上限は効かない）。作成と PATCH は本文の長さや形によらず変換せずに通す。打ち切ると公開は 422 `BODY_TOO_COMPLEX` で、何も書かない。変換のあいだもほかの要求は待たされない。
- `notes-list`: `GET /notes` で一覧を読む。`notes:read` が要る。返すのは他人の公開した公開ノートと自分のノート（未公開なら `published: false`。`state=published` を付けると未公開を除く）で、他人の非公開ノートは管理者のトークンでも返さない。並びは公開日時（未公開なら更新日時）の新しい順（同じなら ID の大きい順）。各ノートは題・タグ・絵文字（`emoji`。付けていなければ `null`）・AI 生成の印（`aiGenerated`）・持ち主（`author`）・公開範囲・`published`・書いたのが人か AI か（`createdByType`・`lastEditedByType`）・作成と更新の日時で、公開したノートは公開中の版の題・タグ・絵文字・AI 生成の印。本文（`markdown`・`html`）・`version`・`permissions` は含めない。
- `notes-list-filter`: `author`（持ち主のユーザー名）・`tag`（全角と半角、英字の大文字と小文字を区別しない。[tags.md](./tags.md)）・`updatedSince`（時差付きの ISO 8601。その時刻ちょうどの更新も含む）で絞り込む。いないユーザー名なら空。
- `notes-list-ai-generated`: `aiGenerated=hide` で、AI 生成の印のあるノートを自分のものも含めて除く（公開したノートは公開中の版の印、未公開なら下書きの印）。`GET /feed`・`GET /me/follows/notes`・`GET /search` も同じ。`GET /feed` は、AI 生成が続いて `limit` 件に足りなければ 10 ページまで読み足す。ほかの値は 400。
- `notes-list-page`: `limit`（1〜100、既定 20）件ずつ返す。続きがあれば `nextCursor` に文字列が入り、`cursor` に付けて同じ絞り込みで読むと続きを返す。最後のページは `null`。形の正しくない `cursor`、範囲外の `limit`、時差のない `updatedSince` は 400（`BAD_REQUEST`）。
- `notes-get`: `GET /notes/{id}` で公開中の版を取得する。`notes:read`（`notes:write` も含む）が要る。`format` で `html`（既定）・`markdown`・`both`・`none`（本文なし）。応答に `published: true` と `revision`（公開中の版の番号）。応答の `headings` に公開中の版の見出し（`depth`・`text`・`anchor`。引用・リスト・脚注の中の見出しは含めない）。`format=markdown` に `heading=<anchor>` を付けると、`markdown` はその見出しから次の同じかより浅い見出しの前までだけ。ないアンカーは 404 `HEADING_NOT_FOUND`、`markdown` 以外の `format` と一緒なら 400 `BAD_REQUEST`。`permissions.edit` は持ち主だけ `true`。まだ公開していないノート（持ち主でも）、他人の非公開ノート、形の正しくない ID は 404。
- `notes-accepts-comments`: `PUT /notes/{id}/accepts-comments` に `{"acceptsComments":false}` を送るとコメントを受け付けなくなり、`true` で戻る（投稿への影響は [comments.md](./comments.md) の `comments-closed`）。応答は `{"acceptsComments"}` で、何度送っても同じ。`GET /notes/{id}` と `GET /notes/{id}/draft`（作成・更新・公開の応答も）の `acceptsComments` に出て、一覧には出ない。初めは `true`。`version`・`updatedAt`・`notes.updated_at`・`note_revisions`・`note_changes`・`outbox_events` は変わらず、公開し直しても残る。まだ公開していないノートでも変えられる。`notes:write` が要り、`notes:read` だけなら 403。ほかの人のノート（管理者でも）とゴミ箱のノートは 404、真偽値でなければ 400。
- `notes-status`: `PUT /notes/{id}/status` に `{"status":"outdated"}` を送ると「この情報は古い」の印を付け、`{"status":"normal"}` で外す。応答は `{"status","successor"}`。外すときも選ぶときも表示中の ID（`expectedSuccessorId`、表示がなければ選ぶときは `null`）を添え、選ぶときは検索結果の版（`successorRevision`）も添える。保存時に違っていたら 409 `SUCCESSOR_CHANGED`。応答の `data.reason` は案内先の変更で `link`、候補の改訂で `revision`。読める範囲で直接・間接に同じノートに戻る案内は 422 `SUCCESSOR_CYCLE`。どちらも印とリンクは変わらない。`outdated` と一緒に `successorId`（公開したことのある、自分が読めるほかのノートの ID）を送ると、代わりに読む新しいノートを選ぶ。省けばいまの選択を変えず、`null` で外し、`normal` にすると忘れる。`status` を省いて `successorId` だけを送ると、印のあるときだけ変え、なければ何も変えずに `{"status":"normal","successor":null}` を返す（どちらも省くと 400）。印がないときはリンクの版・削除先・循環を照合しない。途中で読めないノートに着いたら、先にリンクがない場合と同じ応答になる。後から公開範囲が広がると、保存時には見えなかった循環が見えることがある。`GET /notes/{id}` の `successor`（`{id,title,status}`）は、読む人と持ち主がどちらもそのノートを読めるときだけ出し、読めなければ `null`（選んでいないときと区別できない）。読めない・未公開・ゴミ箱・自分自身のノートは、どれも同じ 422 `SUCCESSOR_UNAVAILABLE`（ほかの人のノートや印のないノートに送ったときも、404 などより先に返す）、`normal` と `successorId` を一緒に送ると 400。`GET /notes/{id}`・一覧・検索などの `status` に出て、`updatedAt`・`version`・`notes.updated_at`・版は変わらず、公開し直しても残る。公開の本文に `clearOutdated: true` を付けたときだけ、同じトランザクションで `normal` に戻り、選んだ新しいノートも忘れる（持ち主だけ。共同編集者は 403。公開が断られるか、公開するものがなければ残る。MCP の `publish_note` は受け取らない。`note_changes` には `publish` の行だけが増える）。`note_changes` には値が変わったときだけ `status` の行が増える（[changes.md](./changes.md)）。`notes:write` が要り、`notes:read` だけなら 403。ほかの人のノート（管理者でも）とゴミ箱のノートは 404、知らない値は 400。
- `notes-public-html`: `GET /internal/notes/{id}/html` は画面サーバー専用。`Authorization: Bearer <WEB_READER_SECRET>`（検証では `.env.example` の `dev-web-reader-secret`）で、公開ノートの公開中の版の `{id, revision, html}` を返す。非公開ノートとまだ公開していないノートは持ち主のものでも 404。値が違うか人のトークンなら 401。この値でほかの手続き（`GET /notes/{id}` など）を呼ぶと 401。
- `notes-auth`: トークンがない・知らない・失効・期限切れ・持ち主が無効なら 401 と `WWW-Authenticate: Bearer`。スコープが足りなければ 403。
- `notes-update`: `PATCH /notes/{id}` で更新する。`notes:draft`（`notes:write` も含む）が要り、`If-Match` に直前に取得したバージョン番号を `"0"`（強い entity-tag）か `0` で付ける。成功は 200 で下書きを返し、バージョン番号が 1 つ上がり、AI の版が 1 つ増える。公開中の版とタグは変わらない。送らなかった `title`・`tags`・`emoji`・`markdown` はそのまま（`emoji` に `null` を送ると外す。`aiGenerated` は `notes-ai-generated`）。食い違えば 409（`CONFLICT`、`data.current` に最新の下書き）、付けなければ 428（`PRECONDITION_REQUIRED`）、形が正しくないか `title`・`tags`・`emoji`・`aiGenerated`・`markdown` のどれもなければ 400。他人の公開ノートは 403、他人の非公開ノートは 404。
- `notes-ai-generated`: AI 生成の印（`aiGenerated`）。下書きに持ち、公開すると版の値が一覧・検索・読む画面に出る。`POST /notes`・`PATCH /notes/{id}` で送った値がそのまま入る。送らなければ、作成では `false`、更新では前のまま。トークンの書き込みでも、ログインのセッションの書き込みでも同じで、自動では付かず、外れない。
- `notes-update-interrupt`: 人の編集セッションが開いているノートに AI が書くと、書く前の内容で `interrupted` の人の版を作ってから AI の版を作り、セッションを閉じる。

## How to get to it (user POV)

- AI エージェントやスクリプトが REST の `/api/v1/notes` を Bearer トークン付きで呼ぶ。
- 画面の書く画面・読む画面（[web-notes.md](./web-notes.md)）。API はログインのセッションの Cookie でも使える（[auth.md](./auth.md)）。
- MCP のツール（[mcp.md](./mcp.md)）。
- 画面の書く画面の「公開する」ボタン。

## Driving it with verify.sh

Preconditions:

- `$V doctor` がすべて `ok`。
- `$V sql "select count(*) from notes"` が `0`。
- `W=$($V token alice notes:write)` と `R=$($V token bob notes:read)` でトークンを 2 つ作る。`$V sql "select u.handle, t.scopes from api_tokens t join users u on u.id = t.user_id"` に 2 行。

- **トークンなし。** `$V capture notes-create-401 -X POST -H 'content-type: application/json' -d '{"title":"x"}' http://localhost:18787/api/v1/notes`。401、`code` が `UNAUTHORIZED`、`headers.txt` に `www-authenticate: Bearer`。
- **スコープ不足。** 同じ要求に `-H "authorization: Bearer $R"` を付けて `notes-create-403`。403、`code` が `FORBIDDEN`。
- **作る。** `$V capture notes-create -X POST -H "authorization: Bearer $W" -H 'content-type: application/json' -d '{"title":"検証のノート","tags":["検証"],"markdown":"# 見出し\n本文"}' http://localhost:18787/api/v1/notes`。201 で `tags: ["検証"]`、`visibility: "public"`、`version: 0`、`publishedRevision: null`、`hasUnpublishedChanges: true`。`$V sql "select tag_id from note_tags"` は 0 行（ほかの人に見えるタグは公開のときに付く）。
- **非公開を作る。** 本文を `{"title":"非公開","markdown":"秘密","visibility":"private"}` にして `notes-create-private`。201。
- **保存された。** `$V sql "select title, visibility, created_by_type, version from notes order by created_at"` が 2 行。`$V sql "select r.number, r.trigger, t.name from note_revisions r join api_tokens t on t.id = r.token_id"` が 2 行で、どちらも版 1、`agent`。401・403 の要求では行が増えていない。
- **公開前は見えない。** `$R` で `GET /notes/<公開の id>` は 404、`GET /notes/<公開の id>/draft` も 404。`$W` の `GET /notes/<公開の id>` も 404 で、`/draft` は 200。`$R` の一覧は 0 件。
- **公開する。** `$V capture notes-publish -X POST -H "authorization: Bearer $W" -H 'content-type: application/json' -H 'if-match: "0"' -d '{"visibility":"public","publishedRevision":null}' http://localhost:18787/api/v1/notes/<公開の id>/publish`。200 で `publishedRevision: 1`、`hasUnpublishedChanges: false`、`version: 0`。`outbox_events` に `note.published`、`note_tags` に `検証`。`<非公開の id>` は `"visibility":"private"` で確定する。`-d '{"visibility":"public","publishedRevision":null}'` と content-type を外すと 403、`if-match` を外すと 428、古い番号なら 409。
- **取得する。** `$V capture notes-get -H "authorization: Bearer $R" "http://localhost:18787/api/v1/notes/<公開の id>?format=both"`。200 で `published: true`、`revision: 1`、`markdown` と `html` の両方。`format=markdown` なら `html` がない。`format=none` ならどちらもなく、`permissions` は `{"edit":true}`（持ち主）。見出しのある本文（`# 障害対応` `## 手順` `### 確認` `## 連絡先`）を公開して `?format=markdown&heading=%E6%89%8B%E9%A0%86`（手順）を読むと、`markdown` が `## 手順` から `### 確認` の節までで、`## 連絡先` を含まない。`heading=x` は 404 `HEADING_NOT_FOUND`、`format` を付けずに `heading` だけなら 400。`$V sql "select headings from note_revisions"` に公開した版の見出しと `offset`。方式の名前は `bearer` と小文字でも通る。
- **画面サーバーの読み手。** `$V capture notes-public-html -H 'authorization: Bearer dev-web-reader-secret' http://localhost:18787/api/v1/internal/notes/<公開の id>/html`。200 で `{"id","revision","html"}`。非公開の id なら 404、`Bearer nope` や `Bearer $W` なら 401、同じ値で `GET /notes/<id>` を呼ぶと 401。
- **一括の書き出し。** 設定の画面で全件と選択を試し、ZIP を展開する。非公開・未公開・編集中の最新版を含み、ゴミ箱・他人のノートを含まないこと、画像の相対パスが開くことを確認する。管理画面の公開版 ZIP には下書き・添付がないこと、一般ユーザーが直接 GET しても拒否されること、閲覧数が増えないことを確認する。
- **他人の非公開。** `$R` で `<非公開の id>` を取ると 404（`NOT_FOUND`）。`$W`（持ち主）なら 200。
- **形の正しくない ID。** `.../notes/not-a-uuid` は 404。
- **一覧（持ち主）。** `$V capture notes-list -H "authorization: Bearer $W" http://localhost:18787/api/v1/notes`。200 で `notes` が 2 件（後に作った非公開が先）、`nextCursor: null`。各ノートに `markdown`・`html`・`version`・`permissions` がない。
- **一覧（他人）。** `$R` で同じ要求を `notes-list-other`。公開の 1 件だけ。
- **絞り込み。** `$R` で `?author=alice` は公開の 1 件、`?author=nobody` は 0 件。`$W` で `?tag=%E6%A4%9C%E8%A8%BC`（`検証`）は公開の 1 件。`?updatedSince=` に `$V sql "select to_char(updated_at at time zone 'Asia/Tokyo', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS') || '%2B09:00' from notes order by updated_at desc limit 1"` の値を付けると、その 1 件（ちょうどの時刻を含む）。
- **ページ送り。** `$W` で `?limit=1` を `notes-list-page1`。1 件で `nextCursor` が文字列。その値を `?limit=1&cursor=<nextCursor>` に付けて `notes-list-page2`。残りの 1 件で `nextCursor: null`。
- **400。** `?cursor=nope` を `notes-list-400`。400、`code` が `BAD_REQUEST`、`content-type: application/problem+json`。`?limit=0`・`?limit=101`・`?updatedSince=2026-11-26T10:00:00`（時差なし）も 400。
- **更新する。** `$V capture notes-update -X PATCH -H "authorization: Bearer $W" -H 'content-type: application/json' -H 'if-match: "0"' -d '{"markdown":"書き直した本文"}' http://localhost:18787/api/v1/notes/<公開の id>`。200 で `version: 1`、`hasUnpublishedChanges: true`、`markdown` が新しい本文。`$V sql "select number, trigger, author_type from note_revisions where note_id = '<id>' order by number"` に版 2（`agent`）が増え、`outbox_events` に `note.revision_created` がもう 1 行。`note_changes` は増えない。`$R` の `GET /notes/<id>` は版 1 の本文のまま。もう一度公開すると `revision: 2` の本文になる。
- **数字だけの If-Match。** `-H 'if-match: 1'` と `-d '{"title":"題を変えた"}'` で `notes-update-bare`。200 で `version: 2`、本文とタグはそのまま。
- **古い If-Match。** もう一度 `-H 'if-match: "0"'` で `notes-update-409`。409、`code` が `CONFLICT`、`data.current.version` が最新の番号（下書き）。`notes` と `note_revisions` は変わっていない。
- **If-Match なし。** ヘッダーを外して `notes-update-428`。428、`code` が `PRECONDITION_REQUIRED`。`W/"2"` や `*`、本文 `{}` は 400（`BAD_REQUEST`）。
- **他人。** `$R` では 403。`bob` の `notes:write` のトークン（`$V token bob notes:write`）では、alice の公開したノートは 403、非公開ノートとまだ公開していないノートは 404。
- **編集中の人のセッションに割り込む。** 人の自動保存で開いたセッションを `$V sql "update notes set body = body || E'\n人の行', session_editor_id = owner_id, session_started_at = now() - interval '5 minutes', last_edited_at = now() - interval '1 minute' where id = '<id>'"` で用意してから、いまのバージョン番号で PATCH する。200 で版が 2 つ増え、`note_revisions` に `interrupted`・`human`・トークンなしで「人の行」を含む版と、そのあとの `agent` の版。`notes` の `session_started_at` と `last_edited_at` は空になる。
- **秘密情報。** 値は gitleaks の pre-commit に止められないよう、手で打たずにシェルでつなぐ（`K="ghp_$(printf 'k3Jd9QwX2mZp7LrT5vB8nY4cF6hS1aE0uGiO')"`）。いまのバージョン番号で `-d "{\"markdown\":\"設定\\nGITHUB_TOKEN=$K\"}"` を PATCH して `notes-secrets-draft`。200 で `secrets.findings` が 1 件（`ruleId: "github-pat"`、`place: "body"`、`line: 2`、`excerpt: "GITHUB_TOKEN=ghp_****"`）、`complete: true`、`secrets` に値そのものがない。続けて `$W` で公開すると `notes-secrets-refused`（422、`code` が `SECRETS_REFUSED`）、`-d '{"confirmSecrets":true}'` でも 422。`$R` の `GET /notes/<id>` は前の版のまま。画面からの公開（422 `SECRETS_FOUND` と「確認して全員に公開」）は [web-notes.md](./web-notes.md)。本文から消して PATCH すると `secrets: {"findings":[],"complete":true}`。打ち切り（`notes-secrets-timeout`）は、キーワードを並べた長い本文（`python3 -c "print('password token secret api_key ' * 20000)"`、約 600 KB）を PATCH すると約 3 秒で `complete: false`。そのあいだに別の端末から `GET /notes` が待たされずに返る（API が止まらない）。トークンで公開すると 422 `SECRETS_REFUSED` で `data.secrets.complete` が false。
- **重い本文。** 強調とコードを並べた行を区切らずに続けた本文（`node -e 'console.log(JSON.stringify({markdown:Array.from({length:8000},(_,i)=>"*a* **b** _c_ `d` "+i).join("\n")}))'`、約 190 KB）を PATCH すると、すぐ 200 で返る。公開すると 6 秒ほどで 200 になり、`GET /notes/<id>?format=html` に変換した HTML が出る。公開のあいだに別の端末から `GET /health` が数ミリ秒で返り、別のノートの PATCH も 200 で返る（API が止まらない）。打ち切り（`notes-too-complex`）は 60 秒かかるので、ふだんの確認では試さない。
- **送り直し（Idempotency-Key）。** `K=$(node -e 'console.log(crypto.randomUUID())')` で値を作り、`$V capture notes-create-idem -X POST -H "authorization: Bearer $W" -H 'content-type: application/json' -H "idempotency-key: $K" -d '{"title":"送り直し"}' http://localhost:18787/api/v1/notes`。同じ要求を `notes-create-idem-replay` でもう一度送る。どちらも 201 で同じ `id`。`$V sql "select count(*) from notes where idempotency_key = '$K'"` が 1、`$V sql "select count(*) from note_revisions where note_id = '<id>'"` も 1。`-d '{"title":"別の題"}'` に変えて `notes-create-idem-reused` は 422、`code` が `IDEMPOTENCY_KEY_REUSED`、`content-type: application/problem+json`。`bob` の `notes:write` のトークンで同じ `$K` を送ると 201 で別の `id`。`-H 'idempotency-key: a b'` は 400（`BAD_REQUEST`）。
- **失効。** `$V sql "update api_tokens set revoked_at = now() where token_hash = encode(sha256('$R'::bytea), 'hex')"` のあと、`$R` での取得は 401。
- **後片付け。** `$V down` してから `$V up` し直す（`DELETE /notes/{id}` はゴミ箱に移すだけで、行は 30 日残る）。

## Gotchas

- `token` は DB に直接書く。発行 API（`/me/tokens`）ができたら、そちらの手順に置き換える。
- `capture` の `request.txt` にはトークンの値がそのまま残る。
- 入力の検証は認証より先に走る。トークンなしでも、200 文字を超える題などの不正な入力は 400 になる。
- `updatedSince` の時差の `+` は、クエリでは `%2B` と書く。そのまま書くと空白になり 400。
- `cursor` は前の応答の `nextCursor` をそのまま送る。中身の形は約束していない。絞り込みは `cursor` に入っていないので、続きのページにも同じ `author`・`tag`・`updatedSince` を付ける。
- 一覧は公開日時（`published_at`、未公開なら `updated_at`）で並ぶ。`$V sql` で書き換えると並びも変わる。`updatedSince` も同じ日時で絞る。
- 他人の非公開ノートは、管理者のトークンでも 404。管理者の閲覧は画面のセッションからの `POST /admin/notes/{id}/read` に限る（[admin.md](./admin.md) の `admin-notes`）。
- 強い entity-tag の `If-Match` は二重引用符も値のうち。シェルでは `-H 'if-match: "0"'` のように単引用符で囲む。
- 割り込みの手順は、人のセッションを DB に直接書いて用意したもので、人の自動保存そのものを通したわけではない。画面の自動保存で開いたセッションへの割り込みは [web-notes.md](./web-notes.md) の「AI の印」で確かめる。
- 公開した版の HTML は `note_revisions.rendered_html` にある。公開するときに作るので、公開したことのない版では null。
- 更新・公開と版の区切りの振る舞いを変えたら、別のスキル `verify-revision-sessions` の検査も走らせる。
- `Idempotency-Key` には期限がなく、ノートとともに残る。検証で同じ値を使い回すと、前に作ったノートが返る（中身が違えば 422）。毎回新しい値を作る。
