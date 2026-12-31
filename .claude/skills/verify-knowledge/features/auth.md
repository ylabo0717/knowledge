# ログインとセッション

画面の利用者が、許可したドメインのメールアドレスに届いた 6 桁のコードか SSO でログインし、Cookie のセッションで API を使う。初めてログインした人はユーザーができ、ユーザー名はアドレスの `@` の前（使われていれば `-2`、`-3`）、表示名は SSO で届いた氏名か、なければ `@` の前になる。トークンで先にできたユーザーとはアドレスでつながる。コードは 10 分・1 回だけで、頼んだブラウザーの Cookie と組でしか使えず、頼み直すと前のコードは使えない。セッションはログインから 30 日（SSO なら 7 日）で切れ、ログアウトで消える。送るのは同じ受信箱（アドレスの `+` から `@` の前までを除いて同じもの）ごとに 15 分に 5 回、照合はアドレスごとに 24 時間に 10 回まで。期限切れのセッションとコード、終わった試行の回数はジョブ処理が毎時消す。ほかのサイトからのフォーム送信は 403。ここでは API の入口を確かめる。画面のログインのページは [web-notes.md](./web-notes.md)。

## Sub-features

- `auth-code`: `POST /auth/code` に `{"email"}` の JSON。許可したドメイン（`.env.example` の `LOGIN_EMAIL_DOMAINS=example.com`）なら 204 と `Set-Cookie: __Host-knowledge-login=…; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=600`、Mailpit に件名「[Knowledge] ログインコード」のメール（本文に `ログインコードは NNNNNN です。`）。アドレスの大文字小文字・全角・前後の空白はまとめる。ほかのドメインと、`,` `;` 空白・2 つ目の `@` を含むアドレス（`a@evil.example,x@example.com` など）は 422（`EMAIL_DOMAIN_NOT_ALLOWED`）でメールも Cookie もない。無効の人のアドレスも 204 で、コードの代わりに「無効になっているため、ログインできません」のメールが届く。
- `auth-login-link`: `apps/api` で `node --import tsx src/login-link.ts <アドレス>`（`DATABASE_URL`・`WEB_ORIGIN`・`ADMIN_EMAILS` が要る）が `<WEB_ORIGIN>/login/link#<秘密の値>` を出す。管理者でも `ADMIN_EMAILS` の人でもなければ、終了コード 1 で何も発行しない。`POST /auth/login-link` に `{"token"}` で 200 と `__Host-knowledge-session`。2 回目、発行し直す前のリンク、10 分を過ぎたリンクは 401 `LOGIN_LINK_INVALID`。画面は `/login/link` の `button "ログイン"`。
- `auth-login`: `POST /auth/login` に `{"code"}` の JSON と、`auth-code` の Cookie。合えば 200 で自分の情報、`__Host-knowledge-login` を消させる `Max-Age=0` と `__Host-knowledge-session=…; Max-Age=2592000` の 2 つの `set-cookie`。`{"code","locale":"en"}` なら、`users.locale` が null の人（承認待ちになる人も）にだけ言語を残す。SSO の `start` の `?locale=en` も同じ。
- `auth-login-fail`: 違うコード、コードの Cookie なし、ほかの人の Cookie、使ったあとのコード、頼み直す前のコード、10 分を過ぎたコード、無効にしたアカウントは 401（`LOGIN_FAILED`）で Cookie なし。6 桁の数字でなければ 400。
- `auth-session`: Cookie で `GET /me` が 200、ノートの API も使える（作ったノートは `createdByType: "human"`）。Cookie がない・知らない・期限切れは 401（`UNAUTHORIZED`）。
- `auth-me-update`: Cookie で `PATCH /me` に `{"editorMode":"source"}`（か `live`）。200 で変えた自分の情報を返し、`users.editor_mode` が変わる。`{"locale":"en"}`（か `ja`）は表示する言語で、`users.locale` が変わる（選ぶまでは null）。`GET /me` の表示名が alice なら `{"baseDisplayName":"alice","displayName":" 山田 太郎 "}` は前後の空白を除いて保存し、`profileConfirmed` が true になる（`users.profile_confirmed_at` が入る）。変更前の表示名を省くと 400、送った名前とすでに同じなら 200、それ以外の名前に変わっていれば 409 で上書きしない。新しく作ったユーザーの `GET /me` は `profileConfirmed: false`。ほかの値・空や 51 文字以上の表示名・空の `{}` は 400、Bearer トークンでは 403（`FORBIDDEN`）。
- `auth-logout`: `POST /auth/logout` は 204 で Cookie を消させ（`Max-Age=0`）、その Cookie は以後 401。ログインしていなくても 204。
- `auth-csrf`: Cookie のセッションで、Origin が違うフォーム送信（`application/x-www-form-urlencoded` など）や、Content-Type も Origin もない POST は 403（`FORBIDDEN`）。Bearer トークンの要求は確かめない。
- `auth-throttle`: 同じアドレスに 5 回送ったあと（`+` の後ろだけを変えて送った分も数える）の `POST /auth/code` と、同じアドレスのコードで 10 回照合したあとの `POST /auth/login` は、送らず照合せずに 429（`TOO_MANY_LOGIN_ATTEMPTS`）と `Retry-After`（窓の終わりまでの秒数）。照合はログインできたら数え直す。ほかの人には効かない。
- `auth-recent`: ログインから 15 分を過ぎたセッション（`sessions.confirmed_at`）で、API トークンの発行、`/admin/notes/{id}/read`、ユーザーの承認・有効化・役割の変更、ノートの引き継ぎ、全体設定の login・mail・sso・semantic-search・mail-templates の `PATCH` を呼ぶと 403（`RECENT_LOGIN_REQUIRED`）で何も変わらない。ほかの操作はそのまま使える。画面はエラーに `/login?confirm=1` のリンクを添え、ログイン中でもログインの画面が開く。そこで入り直すと元のタブで続けられる。対象の一覧は `apps/api/src/openapi.test.ts`。
- `auth-purge`: ジョブ処理の `auth.purge-expired` が、期限の切れた `sessions` と `login_codes`、窓の終わった `login_attempts` を消す。
- `auth-methods`: `GET /auth/methods` は認証なしで `{"code":true,"sso":false}`（使える方式）。
- `auth-sso`: `VERIFY_SSO=true` のとき、`GET /auth/oidc/start?next=/tags` は 302 で ID プロバイダーへ移し、`__Host-knowledge-sso`（`Max-Age=600`）を渡す。戻りの `GET /auth/oidc/callback` はその Cookie を消し、合えばセッションの Cookie（`Max-Age=604800`）と `/login/done?next=…` への 302、合わなければ `/login?sso=failed|email|disabled|pending&next=…` への 302。同じアドレスのユーザーがもういて、まだつながっていなければ、確認コードのメールを送り、コードの Cookie と `/login?sso=link_code&next=…` への 302（送りすぎは `link_throttled`、メールの設定がなければ `link_without_mail`）。そのコードを `POST /auth/login` に送るとつながり、`Max-Age=604800` のセッション。同じ人で 15 分以内にログインした Cookie を送れば、コードなしでつながる。SSO を設定していなければ、start は `/login?sso=failed&next=…` への 302。

## How to get to it (user POV)

- 画面のログインのページ `/login`（[web-notes.md](./web-notes.md)）。ログインしていれば `?next=`（なければ `/`）へ移る（`?confirm=1` のときを除く）。
- REST の `/api/v1/auth/code`・`/auth/login`・`/auth/logout`・`/me`。

## Driving it with verify.sh

Preconditions:

- `$V doctor` がすべて `ok`（Mailpit のコンテナを含む）。
- `$V sql "select count(*) from users; select count(*) from sessions"` がどちらも `0`。
- `M=http://localhost:18025/api/v1`（Mailpit の API）。`code() { curl -s "$M/message/$(curl -s "$M/search?limit=1&query=to:$1" | jq -r '.messages[0].ID')" | jq -r .Text | sed -n 's/^ログインコードは \([0-9]\{6\}\) です。$/\1/p'; }` で、そのアドレスに届いた最新のコードを読める。手早くセッションだけ欲しいときは `S=$($V login alice)`。

- **ほかのドメイン。** `$V capture auth-code-domain -X POST -H 'content-type: application/json' -d '{"email":"alice@example.org"}' http://localhost:18787/api/v1/auth/code`。422、`code` が `EMAIL_DOMAIN_NOT_ALLOWED`、`set-cookie` がなく、Mailpit にメールが来ない。
- **コードを送る。** `-d '{"email":" ALICE@example.com "}' -c /tmp/alice.jar` で `auth-code`。204 と上の形の `set-cookie`。`code alice@example.com` が 6 桁を返す。`$V sql "select email, length(challenge_hash), length(code_hash), expires_at - now() < interval '10 minutes' from login_codes"` が `alice@example.com | 64 | 64 | t`（コードも Cookie の値もそのまま残らない）。
- **違うコード。** `-b /tmp/alice.jar -d '{"code":"000000"}' .../auth/login` で `auth-login-fail`（届いたコードが 000000 なら 000001）。401、`code` が `LOGIN_FAILED`、`set-cookie` がない。`users` と `sessions` は 0 行のまま。Cookie なしで正しいコードを送っても 401。
- **ログイン。** `-b /tmp/alice.jar -d "{\"code\":\"$(code alice@example.com)\"}"` で `auth-login`。200 で `handle: "alice"`、`displayName: "alice"`、`editorMode: null`。`set-cookie` が上の 2 つ。秘密の値を `S=$(grep -io 'knowledge-session=[^;]*' .verify/evidence/<日時>/auth-login.headers.txt | cut -d= -f2)` で取る。同じコードと Cookie でもう一度送ると 401、`login_codes` は 0 行。
- **書き込まれた。** `$V sql "select u.handle, u.email, i.provider, i.subject, i.last_login_at is not null from users u join user_identities i on i.user_id = u.id"` が `alice | alice@example.com | email | alice@example.com | t`。`$V sql "select length(token_hash), expires_at - created_at from sessions"` が `64 | 30 days`。
- **頼み直す前のコード。** bob で 2 回 `auth/code` し（1 回目の Cookie を `/tmp/bob1.jar`、2 回目を `/tmp/bob2.jar`）、1 回目のメールのコードと `/tmp/bob1.jar` で送ると 401。2 回目のコードと `/tmp/bob2.jar` なら 200。
- **Cookie で使う。** `$V capture auth-me -H "cookie: __Host-knowledge-session=$S" http://localhost:18787/api/v1/me` が 200。同じ Cookie と `content-type: application/json` で `POST /notes` すると 201 で `createdByType: "human"`。
- **CSRF。** 同じ Cookie で `-X POST -H 'origin: https://evil.example' -H 'content-type: application/x-www-form-urlencoded' -d 'title=x&markdown=y' .../notes` は 403。`notes` は増えていない。同じ要求を Cookie の代わりに `-H "authorization: Bearer $($V token alice notes:write)"` で送ると 201（Bearer トークンの要求は Cookie で認証しないので、CSRF の確かめを受けない）。
- **ログアウト。** `-X POST -H "cookie: __Host-knowledge-session=$S" -H 'content-type: application/json' .../auth/logout` で `auth-logout`。204 と `Max-Age=0` の `set-cookie`。同じ Cookie の `GET /me` は 401。`sessions` から 1 行消えている。
- **アドレスでつながる。** `$V token carol notes:write` のあとに `$V login carol` すると、`GET /me` の `id` が `$V sql "select id from users where handle = 'carol'"` と同じで、`display_name` は `検証 carol` のまま。
- **@ の前が同じ人。** `.env.example` の `LOGIN_EMAIL_DOMAINS` は `example.com` だけなので、ユーザー名の番号は共通テスト（`packages/adapters/src/users/contract.ts`）で確かめる。
- **無効のアカウント。** `$V sql "update users set status = 'disabled' where handle = 'alice'"` のあと alice で `auth/code` すると 204 だが、コードのメールの代わりに無効だと知らせるメールが届く。まだいない `alice+x` で頼んでも、承認待ちの `alice+x` で頼んでも同じで、ユーザーは増えない。`ADMIN_EMAILS` にあるアドレスは、その人が無効でなければ受信箱では断らない。戻すときは `status = 'active'`。
- **回数制限。** dave で `for i in 1 2 3 4 5; do curl -s -o /dev/null -w '%{http_code}\n' -H 'content-type: application/json' -d '{"email":"dave@example.com"}' http://localhost:18787/api/v1/auth/code; done` はどれも 204。6 回目は 429、`code` が `TOO_MANY_LOGIN_ATTEMPTS`、`retry-after`（900 以下）があり `set-cookie` がない。照合は erin で 1 回 `auth/code` してから、違うコードで 10 回 `auth/login`（どれも 401）、11 回目は正しいコードでも 429 で `retry-after`（86400 以下）。`$V sql "select length(key_hash), count from login_attempts order by count"` に `64 | 6` と `64 | 11`（アドレスはそのまま残らない）。`$V sql "update login_attempts set expires_at = now()"` で窓を終わらせると、erin は同じ Cookie と正しいコードでログインできる（コードの 10 分のうちなら）。
- **掃除。** `$V login alice` のあと `$V sql "update sessions set expires_at = now() - interval '1 second'"`、frank で `auth/code` してから `$V sql "update login_codes set expires_at = now(); update login_attempts set expires_at = now()"`。毎時 0 分の定期実行を待つか、`apps/worker` で `node -e "const {PgBoss}=await import('pg-boss');const b=new PgBoss(process.env.DATABASE_URL);await b.start();await b.send('auth.purge-expired',{});await b.stop()" --input-type=module`（`DATABASE_URL` は検証の DB）でジョブを入れる。数秒で `sessions`・`login_codes`・`login_attempts` が 0 行になり、`grep '試行の回数を' .verify/run/worker.log` に `sessionCount`・`codeCount`・`attemptCount` の行。

- **本人確認。** `$V sql "update sessions set confirmed_at = now() - interval '16 minutes'"` のあと `/settings/tokens` で発行すると、わけとリンクが出て `api_tokens` は増えない。リンクの先でコードを入れて入り直し、元のタブで発行し直すと発行される。

### SSO

`VERIFY_SSO=true $V up` で偽物の ID プロバイダーも起動する（コードのログインを止めた画面は `VERIFY_LOGIN_EMAIL_DOMAINS=` も付ける）。画面から操作する。

- **初めての SSO。** `/login?next=/tags` で「SSO でログイン」を押し、ID プロバイダーの画面で `alice` を押す。`/welcome?next=%2Ftags` に着き、「表示名」の欄に氏名の「佐藤 美紀」が入っている（氏名のない `bob` は「bob」。ユーザー名はどちらも `@` の前）。「はじめる」で `/tags`。もう一度（新しいブラウザーで）すると、じかに `/tags`。
- **同じ人につながる。** 先に `$V login alice` してから、ログインしていないブラウザーで SSO で入ると、「確認コードを入力してください」の画面になり、Mailpit に「SSO のアカウントとの連携の確認コード」が届く。入力するまで `user_identities` は増えない。入力すると、`$V sql "select u.handle, i.provider, i.subject from users u join user_identities i on i.user_id = u.id"` が `alice | email | alice@example.com` と `alice | http://127.0.0.1:18090 | alice` の 2 行（ユーザーは 1 人）。もう一度 SSO で入ると、コードは求められない。
- **断る。** `no-email`（アドレスがない）と `unverified`（`email_verified: false`）を押すと `/login?sso=email` に戻り、わけが出る。`sessions` は増えず、`api.log` にアドレスは出ない。
- **戻り先。** `next=//evil.example/` で始めても、着くのは `/`。
- **SSO だけ。** コードの欄が出ず、`POST /auth/code` は 422。

## Gotchas

- Cookie の名前は `__Host-` で始まり `Secure` が付く。curl の `-c`/`-b` は `http://localhost` でも扱えるが、ほかのホスト名の http では送らない。
- ボディのない POST（`curl -X POST` だけ）は Content-Type がないので CSRF の検査で 403 になる。ログアウトにも `content-type: application/json` を付ける。
- 同じ受信箱（`alice+x@…` と `alice@…` は同じ）に送れるのは 15 分に 5 回まで。`$V login` を繰り返すと 429 になるので、人を変えるか `login_attempts` の窓を終わらせる。
- `capture` の `request.txt` と `headers.txt` にはセッションとコードの秘密の値が残る。外に貼るときは伏せる。
- Mailpit はコンテナを作り直すまでメールを持っている。`search` は新しい順なので、最新のコードを読める。
