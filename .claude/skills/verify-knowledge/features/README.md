# knowledge の機能の地図

このフォルダーは、knowledge の利用者から見える振る舞いを確かめるための、手入れされた正本。操作の前にこの一覧を読み、該当する機能のファイルを手順として使う。手順のコマンドは、リポジトリのルートで `V=.claude/skills/verify-knowledge/scripts/verify.sh` としてから実行する。

## 前提（すべての機能で共通）

- `$V up` で起動し、`$V doctor` がすべて `ok` であること。
- API は `http://localhost:18787/api/v1`、MCP は `http://localhost:18787/mcp`、画面は `http://localhost:13000`。
- データは空から始まる（マイグレーションだけ当たった状態）。シードはない。ユーザーとトークンは `$V token` で作る。`@example.com` のどのアドレスでもログインでき（`$V login <名前>`）、コードは Mailpit に届く。
- 自分で `up` していないインスタンス（開発用の `pnpm dev` やほかの人の検証）は操作しない。

## 操作の決まり

- 各ファイルの「日本時間」は、全体設定のタイムゾーンが初期値（`Asia/Tokyo`）のときの書き方。変えたときは、そのタイムゾーンに読み替える（[admin.md](./admin.md) の `admin-time-zone`）。
- 機能ごとに、前提の状態から始める。書き込んだら、その機能の手順で元に戻すか、`down` して `up` し直す。
- API は公開している HTTP のルートだけを使う。パスとクエリは手順のとおりに書く。
- 画面は ARIA の役割と名前（見出し、ボタン、リンク）で探す。CSS のセレクターや並び順に頼らない。
- 証拠の名前は `<機能>-<小機能>` にする（例: `api-errors-not-found`）。

## 証拠と、確かめられなかったときの報告

- API: `$V capture` の要求・応答ヘッダー・本文・ステータス。
- 画面: `$V page` のスクリーンショット・ARIA・ヘッダー・コンソール。
- 副作用: 操作の前と後の `$V sql` の結果。失敗するはずの要求なら、行が増えていないこと。
- 地図にある入口を確かめられなかったときは、試したコマンドと、満たせなかった前提を書いて報告する。別の入口で確かめたものを、その入口で確かめたとは書かない。
- 501（`NOT_IMPLEMENTED`）は失敗として報告する。到達点を弱めて通さない。

## 各機能のファイルの形

H1 の題と、利用者から見た振る舞いを 1 段落。続けて次の 4 つの H2 をこの順に置く。

1. `Sub-features`: 短い ID と 1 行の説明。
2. `How to get to it (user POV)`: 利用者の入口をすべて。
3. `Driving it with verify.sh`: `Preconditions:` から始め、操作ごとにコマンドと見える結果を組にする。
4. `Gotchas`: 検証を無駄にしたり、誤らせたりする落とし穴。

## 機能

- [死活確認と API の仕様書](./system.md): `GET /health` と `GET /openapi.json`。
- [エラーの応答](./api-errors.md): 404・400・413 と、それぞれ problem+json の形。
- [セキュリティヘッダー](./security-headers.md): API と画面が付けるヘッダー。
- [ジョブ処理のキューと定期実行](./worker-queues.md): 起動時に作るキューと定期実行。止まった編集セッションを人の版にする区切りのジョブと、アウトボックスのイベントを配るジョブ（検索の索引・意味検索の予約・フィード・通知。失敗したイベントの再試行と隔離）、通知のメールを送るジョブ。
- [意味検索の索引（埋め込み）](./semantic-index.md): 公開・見出しの変更・非公開・ゴミ箱・復帰・完全削除で `search_embedding_chunks` の節ができる・入れ替わる・外れる・戻ること、世代の作り直しと切り替え、1 つのノートだけの失敗・隔離・再実行と推論サーバー全体の停止、`EMBEDDING_URL` なしでは作らないこと、偽物の TEI。本物のモデル（ruri-v3 の TEI）での Sentence Transformers との照合・おすすめの検索の評価・時間の計測。
- [画面のトップ](./web-home.md): `/` の表示、ヘッダーの「書く」とメニュー、ヘッダーの検索（Ctrl+K、記事・本・タグ・人の候補、この端末で最近読んだノート）、「すべての更新」「未読」「フィード」「フォロー中」の切り替えと、それぞれの続きへのリンク・0 件のページと終わり・戻ったときのフォーカス・前の URL・再試行。
- [使い方](./help.md): メニューの「使い方」（`/help`）と `GET /manual`、API の起動時の入れ替え、画面の写真の撮り直し方。
- [このサイトについて](./site-guide.md): メニューの「このサイトについて」（`/about`）と `GET /site-guide`、日英のひな形、全体設定での書き換え（画面は `/admin/settings/about`、API は `/admin/settings/site-guide`）と、添付を読める人。
- [ログインとセッション](./auth.md): メールのコードでのログイン、Cookie のセッションでの `/me` とノートの API、ログアウト、CSRF。
- [API トークン](./tokens.md): ログインのセッションでの `/me/tokens` の発行・一覧・失効、トークンの書き込みをまとめて戻す（`/writes`・`/revert`）、1 分の細かさの最終利用、トークンからの管理の 403、画面の「AI とつなぐ（MCP）」（`/settings/tokens`。ヘッダーのメニューから開き、MCP と API のつなぎ方も出す）。
- [ユーザー](./users.md): `GET /users/<ユーザー名>` でその人の情報と、`GET /authors` の書いた人の候補（読めるノートの数、`no-store`）、`GET /users` の指定読者・共同編集者・`@ユーザー名` で呼ぶ人の候補。
- [ノート](./notes.md): Bearer トークンでの作成・取得・一覧と、`If-Match` での更新、自分のノート（`POST /me/notes.zip`）と管理者による公開ノートの書き出し（`GET /notes.zip`）。ノートの絵文字（`emoji`）も題やタグと同じ項目（画面での選び方は [web-notes.md](./web-notes.md) の `web-notes-emoji`）。AI 生成の印（`aiGenerated`）もノートの項目で、自動では付かない（`notes-ai-generated`。画面での付け外しは `web-notes-ai-generated`）。
- [版の履歴と復元](./revisions.md): `GET /notes/{id}/revisions` の一覧（持ち主にはすべて、ほかの人には公開ノートで公開した版だけ、管理者も同じ）、`GET /notes/{id}/revisions/{number}` の全文と `?diff=` の行ごとの差分、`POST /notes/{id}/revisions/{number}/restore` の復元（編集中なら割り込みの版、バージョン番号を上げる、同じ中身なら何も書かない、トークンなら AI の版）、閲覧に数えないこと、画面の版の一覧・差分と全文・「このバージョンに戻す」。
- [下書きへの修正提案](./edit-suggestions.md): `notes:suggest` のトークンからの登録（本文の修正は `POST /notes/{id}/edit-suggestions`、ほかのノートとの関係は `POST /notes/{id}/relation-suggestions`）・一覧・取り下げと、ログインした書き手だけの `apply`・`close`、直せない所の 422、下書きが変わった案の `needs_review`、下書きを読めない人の 404、MCP の 4 つのツール、編集画面の「修正提案」での反映・見送り。
- [下書きの確認を人に頼む](./peer-reviews.md): `POST /notes/{id}/peer-reviews` で頼んだ人にだけ、頼んだときの原稿とその添付ファイルを見せ、コメント・修正提案・確認済みを返してもらう。ほかの人と、取り消し・ゴミ箱・引き継ぎのあとの 404、頼んだあとの変更（`changed`）と差分、頼み直し。
- [自分の PC の AI に頼むレビュー](./reviews.md): 編集画面から頼む `POST /notes/{id}/reviews`・様子を見る `GET /notes/{id}/review`・取り消しと、その依頼だけに使える秘密の値で原稿を読んで結果を届ける `/reviews/{reviewId}` の 2 つの口、範囲の外の文への指摘を案にしないこと、本文の写しが残らないこと。
- [公開範囲の変更とゴミ箱](./visibility-trash.md): `PUT /notes/{id}/visibility`、`DELETE /notes/{id}`、`POST /notes/{id}/restore`、`GET /trash`、`DELETE /trash/{id}`、30 日後に完全に消すジョブ、編集画面の公開範囲の切り替えと「ゴミ箱に移す」、画面の `/trash`。
- [MCP](./mcp.md): Bearer トークンで `/mcp` につなぎ、ツールでノートを探し・読み・書き・公開する。
- [本人への依頼](./requests.md): トークンではできない操作を `POST /operation-requests`（MCP の `request_operation`）で依頼し、本人が `/requests/<ID>` で確かめて実行する。
- [タグ](./tags.md): ノートの項目 `tags` で付けるタグ（本文の `#` はタグにしない）、`GET /tags` の件数・並び・公開範囲、タグの表記と同じタグの見分け方、書く画面のタグの欄、画面の `/tags` と `/tags/<タグ>`。
- [リンクとバックリンク](./links.md): 公開するときの `[[題]]` の解決（ID で書き込み、改題しても切れない）、`@ユーザー名` の解決と補完、`GET /notes/{id}/backlinks` と MCP の `get_backlinks`（参照元の節と文）、読む画面の「このノートへのリンク」、本文の内部リンクの「概要」（`GET /notes/link-previews`）、見つからなかったリンクから書く画面へ。
- [フィード](./feed.md): 公開のときの新規・更新の判定と 24 時間の間隔、イベントから作る `feed_items`、`GET /feed` の形・届いた順の並び（`seq`）・公開範囲・ページ送り、AI の版の印、トップの「フィード」と前回の確認位置の線・「ここまで確認」、同じノートの掲載のまとめと時系列への切り替え。
- [フォロー](./follows.md): `PUT` / `DELETE /tags/{tag}/follow`・`/users/{handle}/follow`（タグは表記を問わない、自分と無効の人は 422）と `/mute`、`PUT` / `DELETE /notes/{id}/mute`（自分のノートは 422、読めなければ 404）、`GET /me/follows`、`GET /me/follows/notes` の並び・`reasons`・重ならないこと・短いメモも並ぶこと、読むたびに決める範囲（やめる・非公開・無効・タグを外す）、本人だけで通知もイベントも作らないこと、タグと人のページのボタン、トップのカードと読む画面のノートの「ミュート」、設定の「フォローとミュート」、トップの「フォロー中」。
- [いいね](./likes.md): `PUT` / `DELETE /notes/{id}/like` の数と状態、自分のノートへのいいね、読めないノートの 404、`GET /notes/{id}` の `likes` と `permissions.like`、読む画面のボタン。
- [通知](./notifications.md): ヘッダーのベル（未読数・個別既読・絞り込み）と `/notifications`、`GET /notifications`・`/notifications/count`・`POST /notifications/seen`・`/notifications/read`、コメント・返信・メンション・いいね・リンクのメール（だれに、件名と本文、いいねは名前なし・1 回だけ）、送るときの確かめ（読めない・消した・無効・24 時間）、送り直し、Mailpit での確かめ方。
- [管理（役割・監査ログ・非公開ノートの閲覧・全体設定・配信の状態）](./admin.md): `ADMIN_EMAILS` での最初の管理者、`POST /admin/notes/{id}/read` と監査ログ、`/admin/settings` と `GET /me` の `defaultEditorMode`、`GET /admin/users`・`PATCH /admin/users/{id}`（自分は 409）・`GET /admin/audit-logs`、`GET /admin/deliveries` と隔離したイベントの再実行、`GET /admin/semantic-index` と隔離したノートの再実行、管理者でなければ 403 と 404 の画面、`/admin` と `/admin/audit-logs`。初回の承認（`LOGIN_REQUIRE_APPROVAL`、`POST /admin/users/{id}/approve`）。
- [変更の一覧（外部連携）](./changes.md): `GET /changes` の upsert と remove、いまの状態で返すこと、cursor と hasMore。
- [Webhook（外部連携）](./webhooks.md): 管理者の `/admin/webhooks`（`GET`・`POST`・`DELETE`・`retry`・`rotate-secret`）、ノートの変更を 1〜2 秒で知らせること、続けて起きた変更をまとめること、署名、値の暗号化しての保存と交換（鍵が替われば `SECRET_UNREADABLE`）、失敗と送り直し、送れないアドレス、監査ログ、画面の `/admin/webhooks`。
- [リンクのカード（外のサイト）](./link-cards.md): 公開したノートかコメントに URL だけを書いた段落のページを、ジョブ処理が読んで題・説明・画像を保存すること、読む画面のカード（`GET /notes/{id}/link-cards`、画像は `/link-cards/<id>`）、全体設定で止めること、プライベートアドレスにはつながないこと、読み直しと、使わなくなったカードの掃除
- [最近の下書きと編集位置の再開](./drafts.md): `GET /me/drafts` の対象（未公開と、公開していない変更があるもの）・並び・ページ送り・仮の見出し・`no-store`、ヘッダーのメニューの「最近の下書き」、`/drafts` から `/me/notes` への移動、書く画面の編集位置の再開（同じ本文のときだけ）。
- [自分のノート](./own-notes.md): `GET /me/notes` と `GET /me/notes/counts` と `GET /me/tasks` の範囲・絞り込み・検索・書き出し・`no-store`、ヘッダーの「自分のノート」の `/me/notes` の絞り込み（状態とタグを重ねる）・検索欄・日付ごとの一覧、「今日のメモ」、「未完了タスク」の `/me/notes/tasks`。
- [本](./books.md): `GET` / `POST /books`、`GET` / `PATCH` / `DELETE /books/{id}`（ノートを読む順に並べたもの。読めないノートを隠す、`If-Match`、`Idempotency-Key`）、`GET /books?q=`・`?note=`、検索の結果の「本」、MCP の `list_books`・`get_book`、ヘッダーのメニューの「本」、本から開いたノートの目次と前後のリンク、「本に入れる」、一覧の `/books`、本のページ、作成と編集の画面（ノートを探して足す・並べ替える・外す）、削除。
- [ブックマーク](./bookmarks.md): `PUT` / `DELETE /notes/{id}/bookmark`（自分のノートも、何度でも同じ）、`GET /notes/{id}` の `bookmarked`、`GET /me/bookmarks` の並びとページ送り、読めなくなったノートを除く、`GET /me/bookmarks/contains` でまとめて読む状態、検索とトップのカード・読む画面の本文の横と下のボタンと入口をまたいだ同期、失敗の知らせ、`/bookmarks`。
- [コメント](./comments.md): `GET` / `POST /notes/{id}/comments` の一覧と投稿（古い順、1 段の返信、Markdown を書いたときに HTML へ、AI のコメント、`@ユーザー名`）、`Idempotency-Key` での投稿の送り直し（201・409 `CONFLICT`・422 `IDEMPOTENCY_KEY_REUSED`）、`PATCH` / `DELETE /comments/{id}` の本人だけの編集と削除（何度でも 204、返信が残れば削除の印）、422 `INVALID_PARENT`・本文の文の引用（`quote`・422 `INVALID_QUOTE`・いまの本文の同じ文への移動）・受け付けないノートへの 403 `COMMENTS_CLOSED`・404 `COMMENT_NOT_FOUND`、草に入る人のコメント、完全削除で消える行、読む画面の「コメント」の欄。
- [閲覧の記録](./views.md): `POST /notes/{id}/views` の 204・404・403・401、トークンでの `GET /notes/{id}` と MCP の `get_note` の自動の記録（経路とトークン）、本人と画面のセッションの取得は記録しない、既読（`note_reads`）、日本時間の日、完全削除で消える行、読む画面の 5 秒の送信。
- [閲覧の集計とマイページの数字](./insights.md): 10 分ごとの `insights.rollup` が作る `note_daily_stats`（昨日と今日の数え直し、冪等）、期限で消さない閲覧の記録、`GET /me/insights` の草・月ごとの読者数と AI 参照回数・ノートごとの数、本人だけの数字、完全削除で消える集計、`GET /me/years/{year}` の年間ふりかえり。
- [利用の記録](./usage.md): `POST /usage-events` と `usage_events`、記事を開いた入口と見ていた時間、検索と開いた結果、つまずき、秘密情報を含む検索の言葉、「利用状況の記録について」のページ、管理者の「利用状況」（`/admin/usage`、`GET /usage/series`・`distribution`・`retention`）と 10 分ごとの `usage.rollup`。
- [画面のマイページと設定](./web-mypage.md): `/me` の名前と今月の読者・草（365 日のマス、日付と回数の説明、狭い画面での横送り）・月ごとの読者・ノートごとの数、空の人の表示、ヘッダーのメニューの「マイページ」、年間ふりかえり（`/me/years/<年>`）とその入口、設定の画面（`/settings`）の表示名・アイコン・エディタの表示方式・ノートの書き出し。
- [ノートの全文検索](./search.md): `GET /search` の日本語の部分一致、すべての語と連続一致（`match`）、並び（一致順・更新順の `sort`）、公開範囲、絞り込み（タイトルのみ・期間も。画面の書いた人・タグの候補と、言葉なしの絞り込み）、ページ送り、索引の鮮度、抜粋と一致した節・一致した場所（`matchedIn`）・語がそろったところ（`coverage`）、画面の一致なしのときの条件を 1 つ変える提案、辞書の言い換えの提案（`paraphrases`）と画面の「関連候補」の枠、おすすめ（`match=hybrid`。全文と意味の RRF、`foundBy`・`semanticSearch`、識別子全体の照合、全文だけへの切り替え。画面の新しい検索の既定、「意味が近い」のカード、「全文検索の結果だけを表示しています」、おすすめで使えない並び順・探すところの案内）、`no-store`。
- [画面でノートを書く・読む](./web-notes.md): ログインの画面、書く画面の自動保存と食い違いの警告（差と別の下書きへの退避）、保存や公開の結果が分からないときの送り直しと確かめ、読む画面、`/api/v1` と `/files` の中継。
- [画面の WebMCP](./web-agent.md): ブラウザーのエージェントへの `snapshot`・`act`・`query`、書く画面の題と本文（`agent-text`）の書き換え、`data-agent-confirm` の操作の人の確認（許可・不許可、確認の間エージェントから隠す）、トークンの画面での登録の解除。
- [添付ファイル](./attachments.md): `POST /attachments` のアップロード（画像・PDF・Office・HTML・テキスト、中身での種類の判定、位置情報などのメタデータの削除と JPEG の向き、415・413・401・403）、`GET /files/{id}/{名前}` の本体（画像でなければダウンロード）と読める人（アップロードした人と、使うノートが一覧に並ぶ人。ほかは 404）、PDF・Office・HTML・テキストの文字の読み取りと PDF の表紙（`GET /attachments/{id}` の `content`）、`note_attachments`、ほかの人のファイルの再利用（元のノートが読める間だけ。本体・表紙・情報・MCP がそろう）と、持ち主への表示できない添付の案内、書く画面の貼り付け・落とすと失敗の表示（再試行・取り消し）、添付が本文に入るまで公開させないこと。
