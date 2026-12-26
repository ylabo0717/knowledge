# 管理（役割・監査ログ・非公開ノートの閲覧・全体設定・配信の状態）

管理者がユーザーの一覧を見て役割（一般 / 管理者）を変え、変えた記録を監査ログで読む。`GET /admin/users`・`PATCH /admin/users/<id>`・`GET /admin/audit-logs`。画面は `/admin` と `/admin/audit-logs`（入口はマイページの「管理画面」）。最初の管理者は API の環境変数 `ADMIN_EMAILS` で決まり、`.env.example` では `alice@example.com`。

## Sub-features

- `admin-emails`: `ADMIN_EMAILS` にある人はログインのたびに管理者になる。初めてなったときだけ監査ログに操作した人が空（`actor: null`）の記録。
- `admin-users`: 一覧は承認待ちが先、次にユーザー名の順で、`email`・役割・`lastLoginAt`。`q`（表示名・ユーザー名・メールアドレスに含む）と `filter`（`pending`・`disabled`・`admin`）で絞れる。`limit` と `cursor` で続き。画面は `/admin` の `search` の欄と `navigation "ユーザーの絞り込み"`。
- `admin-role`: `PATCH {"role":"admin"|"member"}` で変える。変わったときだけ監査ログに残る。自分は 409 `OWN_ROLE`、いない人は 404 `USER_NOT_FOUND`。
- `admin-disable`: `POST /admin/users/<id>/disable`・`/enable`。無効にすると、その人のセッションもトークンもすぐ 401。自分は 409 `OWN_ACCOUNT`。承認待ちの人は `POST /admin/users/<id>/reject` で却下（無効）にし、もう承認されていれば 409 `USER_ALREADY_APPROVED`。戻しても前のセッションは 401 のままで、トークンはまた使える。監査ログは `user.disabled`・`user.enabled`。画面は `/admin` の行の `button "<名前>を無効にする"`・`"<名前>を却下"`・`"<名前>を有効に戻す"` → 確かめるダイアログ。 応答が届かなければ「変更できたかどうかを確認できませんでした。」と出し、一覧は読み直さない。
- `admin-auth`: 管理者でないセッションとトークンは 403。画面は管理者でなければ 404 の画面。
- `admin-notes`: `POST /admin/notes/<id>/read` は他人の非公開ノートと、自分が選ばれていない「指定した人だけ」のノートも返し（`markdown` と `html`）、返す前に監査ログ `note.read_by_admin`（対象はノートの ID）。公開ノートと自分のノートは残さない。まだ公開していないノートとゴミ箱は 404。一般の人とトークンは 403。
- `web-admin-links`: `/admin` の上の `navigation "管理画面のメニュー"` に「利用状況」「全体設定」「監査ログ」「配信の状態」「Webhook」。入口はマイページと、管理者だけのヘッダーのメニューの `menuitem "管理画面"`。
- `web-admin-notes`: `/admin` の `textbox "ノートの URL か ID"` と `button "開く"` で `/admin/notes/<id>` へ。`button "監査ログに残して読む"`（`data-agent-confirm`）を押すまで読まない。ふつうの読む画面は管理者にも「ページが見つかりません」。
- `admin-login-settings`: `GET /admin/settings/login` は `{emailDomains, requireApproval, managedByEnv}`。`.env.example` は `LOGIN_EMAIL_DOMAINS=example.com` なので、`up` のままでは `managedByEnv` が `["emailDomains"]`。両方を画面で変えるなら `VERIFY_LOGIN_EMAIL_DOMAINS= $V up`（alice は `ADMIN_EMAILS` なので入れる）。`PATCH` は `{emailDomains, requireApproval, base}` で、変えると次の `POST /auth/code` からすぐ効く。先に変わっていれば 409 `CONFLICT`、環境変数の項目は 409 `SETTING_MANAGED_BY_ENV`、自分が入れなくなるドメインは 422 `OWN_LOGIN_BLOCKED`（`ADMIN_EMAILS` の人と、SSO があるときは断らない）。監査ログは `settings.login_changed`。画面は `/admin/settings` のタブ `link "ログイン"`。
- `admin-sso-settings`: `GET /admin/settings/sso` は `{issuer, clientId, trustEmail, hasSecret, redirectUri, managedByEnv}`。画面で決めるなら `VERIFY_SSO=true VERIFY_OIDC_ISSUER= $V up` で起動し、`issuer` に `http://127.0.0.1:18090`、`clientId` に `knowledge`、シークレットに `fake-idp-secret`、`trustEmail` に `true`。保存すると、次に開いた `/login` に `link "SSO でログイン"` が出る。`POST /admin/settings/sso/check` はだれもログインさせずにつないでみて `{failure}` を返し、つなげなくても 200 で `failure.reason` が `unreachable`・`not_provider`・`issuer_mismatch`・`client`。設定していなければ 409 `SSO_NOT_CONFIGURED`。`issuer` か `clientId` を変えてシークレットを省くと 422 `SSO_SECRET_REQUIRED`。やめると自分が入れなくなるなら 422 `OWN_LOGIN_BLOCKED`。監査ログは `settings.sso_changed` で、シークレットは入らない。画面は `/admin/settings` のタブ `link "SSO"`。
- `admin-semantic-search-settings`: `GET /admin/settings/semantic-search` は `{url, model, revision, minSimilarity, managedByEnv}`。画面で決めるなら `VERIFY_EMBEDDING_URL= $V up` で起動し、`url` に `http://localhost:18080`、`model` に `fake-bigram`、`revision` に `1`、`minSimilarity` に 0.3 を入れる。保存すると、次の 1 分のジョブが索引を作り始め、`GET /admin/semantic-index` の `state` が `ready` になると `match=hybrid` が `semanticSearch: searched` になる（API もジョブ処理も起動し直さない）。`POST …/check` は短い文を埋め込んでみて `{failure}` を返し、使えなくても 200 で `failure.reason` が `unreachable`・`not_embedding`・`dimensions`・`model_mismatch`（`actual` に実際のモデル）。設定していなければ 409 `SEMANTIC_SEARCH_NOT_CONFIGURED`。監査ログは `settings.semantic_search_changed`。画面は `/admin/settings` のタブ `link "意味検索"`。
- `admin-mail-settings`: `GET /admin/settings/mail` は `{host, port, security, username, fromAddress, fromName, hasPassword, managedByEnv}`。`up` のままでは `SMTP_URL` があるので `managedByEnv` が `true`。画面で決めるなら `VERIFY_SMTP_URL= $V up`（ログインは `apps/api/src/login-link.ts` で発行した URL）で起動し、`host` に `localhost`、`port` に 11025、`security` に `opportunistic` を入れる。`POST /admin/settings/mail/test` は自分宛てに送り、`{to, failure}`。渡せなくても 200 で、`failure.reason` が `unreachable`・`encryption`・`auth`・`refused`・`other`。設定していなければ `POST /auth/code` もテストも 409 `MAIL_NOT_CONFIGURED`。サーバーの項目を変えてパスワードを省くと 422 `MAIL_PASSWORD_REQUIRED`。SSO を設定していないのに `host` を空にすると、誰もログインできなくなるので 422 `SSO_REQUIRED`。画面では、テストメールに失敗したあとに別の内容で保存できると、前の失敗が消える。監査ログは `settings.mail_changed` で、パスワードは入らない。画面は `/admin/settings` のタブ `link "メール"`。
- `admin-mail-templates`: `GET /admin/settings/mail-templates` は `{templates: [{kind, ja, en, customized, defaults, subjectVariables, textVariables, requiredVariables}]}`。`PATCH /admin/settings/mail-templates/<kind>` は `{ja: {subject, text}, en, base: {ja, en}}` で、次に送るメールから使う（`login_code` を変えて `POST /auth/code` を送り、Mailpit で見る）。`defaults` と同じ文を送ると `customized` が `false` に戻る。使えない `{{名前}}` か必要な名前の抜けは 422 `MAIL_TEMPLATE_INVALID` で `data` に `locale`・`reason`・`name`。`POST …/<kind>/preview` は `{ja, en}` を送ると見本の値を入れて返し、保存しない。監査ログは `settings.mail_template_changed`。画面は `/admin/settings` のタブ `link "メールの文面"` → 種類のリンク → `textbox "件名（日本語）"` など、`button "初期の文面に戻す"`（保存するまで効かない）、`button "プレビュー"`、`button "保存する"`。
- `admin-settings`: `GET /admin/settings` は `{"defaultEditorMode":"live","searchParaphrases":[],"fileMaxMib":100}`（初期値）。`fileMaxMib`（画像でない添付の上限。1〜500 の整数）は、変えたあとのアップロードと `GET /me` の `fileMaxMib` にすぐ効く（[attachments.md](./attachments.md) の `attachments-size`）。`searchParaphrases`（検索の言い換えの辞書。1 組に言い方 2〜10 個、100 組まで、言い方に改行と `,` `，` `、` は使えない）は変えたあとの `GET /search` の `paraphrases` にすぐ効く（[search.md](./search.md) の `search-paraphrases`）。`PATCH` は、もとにした全体設定（`GET` の応答そのもの）を `base` で必ず送る（`{"defaultEditorMode":"source","searchParaphrases":[],"fileMaxMib":100,"base":{"defaultEditorMode":"live","searchParaphrases":[],"fileMaxMib":100}}`）。そのあとに変わっていれば 409 `CONFLICT` で何も変えず、`data.current` にいまの設定。もう送った内容なら `base` が違っても 200。変えると `GET /me` の `defaultEditorMode` が変わり、`editorMode` が null の人の書く画面がその方式で開く。変わったときだけ監査ログ `settings.changed`（対象 null、detail は JSON）。一般の人とトークンは 403。
- `web-admin-settings`: `/admin/settings` の `combobox "エディタの既定の表示方式"`、`textbox "検索の言い換え"`（1 行に 1 組を「、」で区切る）と `button "保存する"`（`data-agent-confirm`）。保存で `status "保存しました"`。辞書の形が違えば送らずに `alert`「<行> 行目: <契約の説明>」。開いたあとにほかの画面が変えていれば保存せずに `alert`「…保存していません…」と「最新の設定」を出し、欄に書いたものは残る。もう一度保存すると上書きする。
- `web-admin`: `/admin` の表、行の `button "<名前>を管理者に変更"` → 確かめるダイアログ（確定に `data-agent-confirm`）、`/admin/audit-logs` の表。
- `admin-deliveries`: `GET /admin/deliveries` は、未配信（`pending`）・再試行待ち（`retrying`）・隔離（`quarantined`）の件数、最も古い未配信の時刻（`oldestPendingAt`）、失敗したイベント（`failed`。種類・対象の ID・失敗した回数・失敗の種類・次の時刻。隔離したら `nextAttemptAt` が null）。ノートの題と本文は出ない。`POST /admin/deliveries/<id>/retry` は隔離したイベントを次の配信に乗せて 204（隔離していなければ何もせず 204、なければ 404 `EVENT_NOT_FOUND`）。一般の人とトークンは 403。失敗するイベントの作り方は [worker-queues.md](./worker-queues.md) の「失敗するイベントを飛ばす」。
- `web-admin-deliveries`: `/admin` の `link "配信の状態"` → `/admin/deliveries`。4 つの数と、失敗したイベントの表。隔離した行に `button "<イベント>（<ID>）の配信を再実行"`（`data-agent-confirm`）。押すと行が消えて「未配信」が 1 増える。失敗がなければ「失敗したイベントはありません。」。
- `admin-announcement`: `GET`・`PATCH /admin/settings/announcement` は `{message}`（PATCH は `base: {message}` も）。空でなければ、ログイン中の全員の `GET /announcement` が `{announcement: {id, message}}` になり、空なら `null`。文を変えると `id` が変わる。トークンは 403。画面は `/admin/settings` のタブ `link "お知らせ"`。どの画面でも右下に `region "お知らせ"` が出て、`button "お知らせを閉じる"` で閉じると、文が変わるまで出ない（localStorage の `closed-announcement`）。監査ログは `settings.announcement_changed`。
- `admin-semantic-index`: `GET /admin/semantic-index` は、意味検索の索引を使えるか（`state` が `ready`・`notStarted`・`building`・`tooManyQuarantined`）、初期構築の残りと隔離と許す数（`initialBuild`）、未処理（`pending`）・隔離（`quarantined`）の件数、最も古い未処理の時刻（`oldestPendingAt`）、失敗したノート（`failed`。`noteId`・失敗した回数・失敗の種類・次の時刻）。ノートの題と本文は出ない。意味検索を設定していなければ `{"configured":false}` だけ。`POST /admin/semantic-index/notes/<id>/retry` は隔離したノートだけを次のジョブに乗せて 204（隔離していなければ何もせず 204）。一般の人とトークンは 403。失敗するノートの作り方は [semantic-index.md](./semantic-index.md) の「1 つのノートだけ失敗させる」。
- `web-admin-semantic-index`: `/admin/deliveries` の `region "意味検索"`（イベントは `region "イベント"`）。「索引」（使える・作成前・作成中・停止）・「未処理」・「隔離」・「最も古い未処理」と、使えないときのわけの 1 行、失敗したノートの表。隔離した行に `button "ノート（<ID>）の埋め込みを再実行"`（`data-agent-confirm`）。設定がなければ「意味検索は設定されていません。」だけ。

## How to get to it (user POV)

- alice（`alice@example.com`）でログインし、マイページの `link "管理画面"`。bob にはこのリンクがない。

## Driving it with verify.sh

Preconditions: `$V doctor` がすべて `ok`。bob が一度ログインしている（一覧に並ぶため）。

- **画面。** alice で bob を管理者にし、監査ログに「設定（ADMIN_EMAILS）」と「alice」の 2 行。
- **非公開ノート。** bob の非公開ノートを alice が読み、監査ログに「非公開のノート（ID）を読んだ」。
- **全体設定。** alice が「記法を常に表示」にすると、bob の書く画面がライブプレビューでなくなる。`$V sql "select * from site_settings"`。
- **DB。** `$V sql "select action, actor_id is null, detail from audit_logs order by created_at"`。
- **断る。** 一般の bob で `GET /api/v1/admin/users` は 403、`/admin` は「ページが見つかりません」。alice が自分を `member` にすると 409 `OWN_ROLE`。

## 初回の承認（LOGIN_REQUIRE_APPROVAL）

既定（`.env.example`）は承認なし。`/admin/settings/login` で変えるか、`VERIFY_LOGIN_REQUIRE_APPROVAL=true verify.sh up` で API を承認ありで起動する。

- `login-approval`: 初めての人はコードが合っても `POST /auth/login` が 403 `APPROVAL_PENDING` でセッションの Cookie なし、画面は「管理者の承認を待っています」。有効な管理者に「ログインの承認待ちの人がいます」のメール（Mailpit）。もう一度試しても知らせ直さない。`/admin` の行に「承認待ち」と「承認」。押すと印が消え、本人に「ログインできるようになりました」、監査ログに「〇〇を承認」。そのあとはログインでき `/welcome` へ。`ADMIN_EMAILS` の人は待たない。
