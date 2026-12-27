# 本番で動かす

オンプレのサーバー 1 台で、Docker Compose で動かす。

| サービス         | 中身                                                                                                                                                                       |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `caddy`          | 前段の HTTPS。外に開くのはここ（80・443）だけ。`/mcp` と添付ファイルのアップロードは API へ、`/metrics` は `otel-collector` へ（任意、下の「監視する」）、ほかは画面へ渡す |
| `web`            | 画面（Next.js）。ブラウザーからの `/api/v1` と `/files` を API へ中継する                                                                                                  |
| `api`            | API サーバー（REST と MCP）                                                                                                                                                |
| `worker`         | ジョブ処理（版の区切り、検索の索引と意味検索の埋め込み、フィード、集計、掃除）                                                                                             |
| `migrate`        | 起動のたびに DB を最新の形にし、`api` と `worker` がつなぐ DB の利用者を用意して終わる。終わってから 2 つが起動する                                                        |
| `postgres`       | PostgreSQL（pg_bigm・pgvector）                                                                                                                                            |
| `versitygw`      | 添付ファイルを置く S3 互換ストレージ                                                                                                                                       |
| `gotenberg`      | 添付の Word と PowerPoint を、画面に表示する PDF に変換する（LibreOffice）。`worker` からだけつながり、外へは出られない                                                    |
| `reader`         | 添付の PDF・Word・PowerPoint・HTML・テキストから、検索に使う文字と PDF の表紙を取り出す。`worker` からだけつながり、外へは出られない                                       |
| `otel-collector` | 計測を集めて Prometheus に渡す（任意、下の「監視する」）。つながるコンテナは `api`・`worker`・`caddy` だけで、外へは出られない                                             |
| `create-bucket`  | API とジョブ処理が使うストレージのアカウントとバケットを用意して終わる                                                                                                     |

ログインは許可したドメインのメールアドレスに送るコードか、SSO（下の「SSO」）で行う。メールは SMTP サーバーに渡す。渡す先は管理画面で決める。

## 必要なもの

- x64（amd64）の Linux サーバーと Docker（Compose v2）
- 利用者が開くホスト名と、その名前の証明書（社内の CA で発行したものなど）
- ログインのコードと通知のメールを渡す社内の SMTP サーバー

## 配布物を手に入れる

サーバーに置くのは、[GitHub の Releases](https://github.com/ylabo0717/knowledge/releases) の `knowledge-<版>.tar.gz` だけ。ソースコードもビルドも要らない。中の `compose.yaml` は、その版のイメージをダイジェストで固定して指している。
イメージは GitHub のレジストリー（`ghcr.io`）から取る。

配布物は、ブラウザーでダウンロードしてサーバーに写す。

公式のリポジトリで作られたものかは、[GitHub CLI](https://cli.github.com/) で確かめられる。`compose.yaml` がイメージをダイジェストで指しているので、配布物が本物なら、取ってくるイメージも同じものになる。

```bash
gh attestation verify knowledge-<版>.tar.gz --repo ylabo0717/knowledge --signer-workflow ylabo0717/knowledge/.github/workflows/release.yml
```

Releases には、使っているソフトウェアの一覧（`sbom.cdx.json`）と、OS のパッケージを含むイメージごとの脆弱性の検査の結果（`image-scan-<版>.tar.gz`）も載せている。検査の結果は、その版を出したときのもの。

## 初めて起動する

```bash
mkdir -p /opt/knowledge
tar -xzf knowledge-<版>.tar.gz -C /opt/knowledge --strip-components=1
cd /opt/knowledge
install -m 600 .env.example .env   # 秘密の値を入れるので、自分だけが読めるようにして、値を埋める
mkdir -p -m 700 certs         # cert.pem（中間証明書も続けて入れる）と key.pem を置く
mkdir -p ca                   # SMTP サーバーや Webhook の送り先の証明書を社内の CA が発行しているなら、その CA の証明書を ca.pem として置く
docker compose up -d
docker compose ps             # migrate と create-bucket が Exited (0)、ほかが running（api と web は healthy）
```

まだメールを送れないので、最初の管理者は、サーバーで発行した URL でログインする（下の「メールを使わずにログインする」）。続けて、管理画面の「全体設定」で次を決める。

1. 「メール」で SMTP サーバーと差出人を入力し、テストメールが自分に届くことを確かめて保存する
2. 「ログイン」で、ほかの人がログインに使うメールアドレスのドメインを入力する

ログアウトして、届いたコードでログインできれば動いている。また、止まったときに知らせが来るようにする（下の「監視する」）。
ログインの Cookie は `Secure` なので、HTTP や証明書の名前が合わない状態ではログインできない。
`migrate`・`api`・`worker` が起動しないときは、`docker compose logs migrate api worker` の `FATAL` の行に、直す設定の名前が出る。
テストメールで「暗号化した通信を始められませんでした」と出るときは、ポートと暗号化の組み合わせを確かめる。合っていれば、`ca/ca.pem` がない。SMTP サーバーの証明書を発行した CA の証明書（PEM）を置いて `docker compose restart api worker` する。証明書の検証は切らない（なりすましたサーバーにコードを渡してしまう）。

### メールを使わずにログインする

最初の管理者がメールを設定する前や、メールが届かないとき、ログインの設定を間違えて入れなくなったときは、サーバーで 1 回限りのログインのリンクを発行する。`ADMIN_EMAILS` にあるアドレスか、いまの管理者のアドレスを渡す。

```bash
docker compose exec api node --import tsx src/login-link.ts admin@example.com
```

出てきた URL を 10 分のうちにブラウザーで開き、「ログイン」を押す。URL を知っている人はだれでも管理者として入れるので、ほかの人に渡さない。

### 重要な操作の前の本人確認

次の操作は、ログインしてから 15 分を過ぎると、もう一度ログインするまでできない。開いたままの画面や盗まれた Cookie だけでは、権限を広げられないようにするため。

- API トークンの発行
- 管理者が、ほかの人の非公開ノートを監査ログに残して読む
- ユーザーの承認、有効化、役割の変更と、ノートの引き継ぎ
- 全体設定の「ログイン」「メール」「SSO」「意味検索」と、メールの文面の変更

却下・無効化と「ログインとトークンを失効」は、急ぐときに止まらないよう対象にしていない。上の 1 回限りのリンクでのログインも本人確認になる。

SSO での本人確認には、ID プロバイダーがログインし直しの求め（`prompt=login`・`max_age`）に応じ、確かめた時刻（`auth_time`）を返すことが要る。Google は[応じない](https://developers.google.com/identity/siwg/security-bundle)ので、Google Workspace を使うなら SSO だけにせず、ログインの設定のドメインも入れておき、メールのコードで確認する。SSO だけにすると、管理者でない人は、API トークンを発行できなくなる。

## SSO（任意）

OpenID Connect の ID プロバイダー（Entra ID、Keycloak、Google Workspace など）でログインできる。設定するとログインの画面に「SSO でログイン」が出る。

1. ID プロバイダーに、秘密の値を持つ Web アプリとして登録する。戻り先（リダイレクト URI）は `https://<SITE_ADDRESS>/api/v1/auth/oidc/callback`
2. 管理画面の「全体設定」の「SSO」に、発行者の URL（後ろに `/.well-known/openid-configuration` を続けて開けるもの）・クライアント ID・クライアントシークレットを入れ、「接続を確認」で確かめてから保存する
3. ログアウトする前に、別のブラウザーで SSO のログインを試す。いまのアカウントと同じアドレスなら、届いた確認コードを入力する

構成をファイルで管理するなら、画面の代わりに `.env` に `OIDC_ISSUER`・`OIDC_CLIENT_ID`・`OIDC_CLIENT_SECRET`・`OIDC_TRUST_EMAIL` を書いて `docker compose up -d` で起動し直す。`.env` の値は画面の設定より優先し、画面では変えられなくなる。

SSO だけにするなら、管理画面の「全体設定」の「ログイン」（`.env` に書いたなら `LOGIN_EMAIL_DOMAINS`）でドメインを空にする。通知はメールで送るので、メールの設定は SSO だけでも要る。

すでにいるユーザーと同じアドレスの人が初めて SSO でログインすると、そのアドレスに確認コードを送り、入力してもらってからつなぐ。ログインのドメインを空にしていても送る。アドレスが同じだけでつなぐと、ID プロバイダーで他人のアドレスを名乗れた人が、その人のアカウントに入れてしまうため（アドレスを引き継いだ人にはコードも届くので、辞めた人は無効にしておく）。確認は 1 回だけで、次からは ID プロバイダーの発行者と ID（`iss` と `sub`）で見分ける。発行者を変えたときは、全員がもう一度確認する。メールを使わないなら、15 分以内にログインしたブラウザーで `/login?confirm=1` を開き、「SSO でログイン」を押すと、コードなしでつながる（管理者は、上の「メールを使わずにログインする」のリンクで先に入る）。

SSO のログインで新しくできたユーザーの表示名には、ID プロバイダーの氏名（`name`）が入り、本人が初回の画面で直せる。Entra ID では、氏名のための追加の設定は要らない。

- **だれがログインできるかは、ID プロバイダーの側で絞る。** ログインの設定のドメインは SSO には効かない。Google Workspace では OAuth の対象を「内部」にする（「外部」だと、だれの Google アカウントでも入れる）。初めての人を管理者が承認してから入れるなら、管理画面の「全体設定」の「ログイン」で承認を必要にする
- **「ログインに使うメールアドレス」（`OIDC_TRUST_EMAIL`）で「確認済みかどうかを知らせないものも使う」（`true`）を選ぶのは、アドレスを管理者だけが決める ID プロバイダーに限る。** アドレスを確かめたと知らせない（`email_verified` を返さない）ID プロバイダーのアドレスを、それでも信じる設定。利用者が自分でアドレスを変えられるのに選ぶと、他人のアドレスを名乗って、その人としてログインできてしまう

### Entra ID の場合

Microsoft の文書に沿った手順で、本物の Entra ID ではまだ確かめていない。

1. Microsoft Entra 管理センターの「アプリの登録」で新しく登録する。アカウントの種類は、この組織のディレクトリだけ（シングルテナント）。リダイレクト URI は種類を「Web」にして上の URL
2. 「証明書とシークレット」でクライアントシークレットを作り、「値」をクライアントシークレットにする。期限（最長 2 年）が切れるとだれも SSO でログインできなくなるので、切れる前に作り直す
3. 「トークン構成」でオプションの要求の `email` を ID トークンに足す。ユーザーの「メール」が空の人はログインできない
4. 管理画面の「SSO」に、発行者の URL `https://login.microsoftonline.com/<テナント ID>/v2.0`、クライアント ID（アプリケーション ID）、シークレットの値を入れ、「確認済みかどうかを知らせないものも使う」を選ぶ
5. 使える人を絞るなら、「エンタープライズ アプリケーション」のプロパティで割り当てを必須にし、使う人かグループを割り当てる

テナント ID の代わりに `common`・`organizations` は使えない（よその組織の人が入れてしまうので、アプリが断る）。

### 管理者に強い認証を求める

メールのコードには多要素認証を足せない。管理者に求めるなら、ID プロバイダーの側で設定し、メールのコードを止める。

1. ID プロバイダーで、このアプリに多要素認証（できれば、偽のサイトに入力させる攻撃を防げるパスキーやセキュリティキー）を必須にする。Entra ID では条件付きアクセスを使う
2. ID プロバイダーが、本人を確かめた時刻（`auth_time`）を ID トークンに入れるようにする。Entra ID では「トークン構成」でオプションの要求の `auth_time` を足す。入っていないと、上の「重要な操作の前の本人確認」を SSO では済ませられない
3. 別のブラウザーで SSO のログインを試し、続けて「AI とつなぐ（MCP）」でトークンを発行できることを確かめる
4. 管理画面の「全体設定」の「ログイン」でドメインを空にし、SSO だけにする。片方だけ残すと、管理者もメールのコードで入れてしまう

ID プロバイダーが止まったときは、上の「メールを使わずにログインする」のリンクで入る。リンクを発行できるのはサーバーに入れる人なので、サーバーへの接続も同じ強さで守る。緊急のログインで直したあとは、ログアウトする。

### SSO でログインできないとき

`docker compose logs api` の `api.sso` の行を見る。

- 「SSO のログインを始められなかった」：API のコンテナから ID プロバイダーにつながらないか、発行者の URL が違う。管理画面の「接続を確認」でわけが分かる。証明書を社内の CA が発行しているなら、`ca/ca.pem` を置いて `docker compose restart api worker` する
- 「SSO の戻りを確かめられなかった」：クライアント ID・シークレットの違いや期限切れ
- 「ID プロバイダーが、いま本人を確かめたと知らせなかった」：重要な操作の前の本人確認で、ID トークンに `auth_time` がないか、時刻が古い。上の「管理者に強い認証を求める」の 2 を済ませ、サーバーの時計が合っているかも確かめる
- 「SSO で確かめた人をログインさせられなかった」：DB か、承認を知らせるメール（初回の承認が必要なとき）か確認コードのメールの不調
- 「SSO で届いたメールアドレスを使えないので断った」：`hasEmail` が false ならアドレスが届いていない。true で `emailVerified` が null なら、「ログインに使うメールアドレス」の設定を決める

## ログインの限り

次のことは防げないか、知ったうえでそのままにしている。使う前に、組織の決まりに合うかを確かめる。

- メールのコードの強さは、メールボックスの守りと同じ。標準（NIST SP 800-63B-4）は、メールを認証の手段として認めていない。偽のサイトにその場でコードを入力させる攻撃も防げない。気になるなら SSO だけにする
- メーリングリストなど、何人かで受け取るアドレスでもログインできる。防ぐなら、管理画面の「全体設定」の「ログイン」で初回の承認を必要にする
- 辞めた人のアドレスを別の人に使い回すと、その人は前の人のユーザーとしてログインする。アドレスは使い回さず、辞めた人は管理画面で無効にする（無効にしたアドレスでは、だれもログインできない）
- ID プロバイダーで無効にした人も、ログイン中のセッションが切れるまで使える（SSO でのログインは最長 7 日、コードでのログインは最長 30 日）。すぐに止めるなら、管理画面でも無効にする
- ログインしたままの端末をなくしたら、管理画面でその人の「ログインとトークンを失効」を押す。すべてのセッションと API トークンが使えなくなり、本人はすぐにログインし直せる。SSO を使っているなら、ID プロバイダーでもその人のセッションを切る。切らないと、なくした端末からログインし直せる
- 他人のアドレスでコードを間違え続けると、その人は最長 24 時間、コードではログインできなくなる。コードを頼むたびに本人へメールが届くので気づける
- SSO をやめる操作と、ログインのドメインを空にする操作を 2 人の管理者が同時に行うと、だれもログインできなくなることがある。上の「メールを使わずにログインする」で入って直す

## 新しい版に上げる

Releases の説明で変更を確かめ、新しい版の配布物を同じ場所に重ねて展開する。`.env`・`certs/`・`ca/` は配布物に入っていないので、そのまま残る。新しい設定が増えていないかは `.env.example` と見比べる。

```bash
cd /opt/knowledge
./backup.sh /backup/knowledge                                     # 前の版に戻すときに要る
tar -xzf knowledge-<新しい版>.tar.gz -C . --strip-components=1
docker compose pull                                               # 動かしたまま、新しいイメージを取っておく
docker compose up -d
docker compose restart caddy gotenberg otel-collector             # Caddyfile などの設定ファイルは、起動し直さないと読み直さない
```

`migrate` が新しいマイグレーションを当ててから、`api` と `worker` が新しいイメージで起動し直す。
どちらも、受けている要求と動いているジョブのいまの 1 件を終えてから止まるので、止まるまでに最長で 1 分ほどかかることがある。
上がったかは、管理画面（`/admin`）のいちばん下に出るバージョンで確かめる。新しい版が出たことは、knowledge からは知らせない。GitHub のリポジトリの Watch → Custom → Releases で、メールで受け取れる。
配布物のファイル（`compose.yaml`・`Caddyfile` など）を書き換えていると、展開で元に戻る。`compose.yaml` を変えたいときは、`compose.override.yaml` に書く。

監視のマシンでは、配布物の `monitoring/` を同じ場所に重ねて展開し、`docker compose pull` のあと `docker compose up -d --force-recreate` する。知らせの条件とグラフの設定も、起動し直さないと変わらない。ためた計測は残る。

### 使わなくなったイメージを消す

上げるたびに、前の版のイメージがディスクに残る。新しい版で問題なく動くことを確かめたら消す。

```bash
docker image prune -a   # どのコンテナも使っていないイメージをすべて消す
```

`-a` を付けないと、配布物のイメージは消えない（ダイジェストで指しているので、使っていなくても「名前のないイメージ」とみなされない）。DB と添付ファイルのボリュームは消えない。同じサーバーで動かしているほかのサービスのイメージも、止めて削除したコンテナのものなら消える。前の版に戻すときは、もう一度取りに行く。

### PostgreSQL のメジャー版が変わるとき

PostgreSQL は、メジャー版（17 から 18 など）が違うとデータのファイルを読めず、新しいイメージに替えただけでは起動しない。Releases の説明に「PostgreSQL のメジャー版が変わる」とあるときは、上の手順の代わりに、中身を書き出して新しいボリュームに入れ直す。ボリュームを消すので、先に別のマシンで、下の「戻す」の手順で戻せることを確かめておく。

```bash
cd /opt/knowledge
docker compose stop caddy web api worker              # 書き込みを止める。ここから最後まで使えない
backup="$(PLAINTEXT=1 ./backup.sh /backup/knowledge)" # 前の版の PostgreSQL で書き出す。すぐに入れ直すので暗号化しない
ls -lh "$backup"
```

`db.dump` と `objects.tar` があり、大きさが 0 でないことを確かめる。なければ先へ進まず、`docker compose up -d` で動かし直す。あれば、同じシェルで続ける。

```bash
docker compose rm -sf postgres
docker volume rm knowledge_postgres-data              # 前の版のデータを消す
tar -xzf knowledge-<新しい版>.tar.gz -C . --strip-components=1
docker compose pull
docker compose up -d --wait postgres                  # 新しい版の、空の DB ができる
docker compose exec -T postgres pg_restore -U knowledge -d knowledge --no-owner --no-privileges --exclude-schema=pgboss --exit-on-error < "$backup/db.dump"
docker compose up -d
docker compose restart caddy gotenberg otel-collector
./record-backup.sh                                    # 入れ直した中身はバックアップにあるので、取れていないと知らされないよう記録する
```

ここで `restore.sh` は使わない。中身はいまのものなので、ログインやトークンを使えなくする必要がない。暗号化していない `$backup` は、動くことを確かめたら消すか、暗号化したものを取り直す。

前の版に戻すときも同じで、前の版の配布物を展開し、ボリュームを消して作り直してから、上げる前のバックアップを入れる。

### 前の版に戻す

前の版の配布物を重ねて展開し、`docker compose up -d` と `docker compose restart caddy gotenberg otel-collector` を実行する。前の版の `.env.example` にあって、いまの `.env` から消した設定は、先に書き戻す（ストレージの管理者の鍵を分ける前の版に戻すなら `S3_ACCESS_KEY_ID=knowledge`）。ないと起動の前に止まる。DB は新しい版の形のまま残る。前の版がそれで動かなければ、前の版の配布物を展開したまま、下の「戻す」で、上げる前に取ったバックアップの中身に戻す（上げたあとに書かれたものは失われる）。

## 証明書を替える

`certs/cert.pem`（中間証明書も続けて入れる）と `certs/key.pem` を新しいものに置き換え、読めることを確かめてから前段を起動し直す。`docker compose up -d` では、古い証明書のまま変わらない。

```bash
docker compose exec caddy caddy validate --config /etc/caddy/Caddyfile   # 「Valid configuration」と出なければ、起動し直さずに証明書と鍵を見直す（前段が起動できなくなる）
docker compose restart caddy                                             # 数秒だけつながらなくなる
echo | openssl s_client -connect <SITE_ADDRESS>:443 -servername <SITE_ADDRESS> 2>/dev/null | openssl x509 -noout -enddate   # 新しい期限が出る
```

社内の CA の証明書（`ca/ca.pem`）を置くか替えたときは `docker compose restart api worker`、監視のマシンの `monitoring/ca/` なら、そのマシンで `docker compose restart` する。

## 秘密の値を替える

`.env` の値が漏れたおそれがあるときや、知っている人が管理から外れたときに替える。新しい値は `openssl rand -hex 32` で作り、`.env` を書き換えて `docker compose up -d` を実行すると、その値を使うサービスだけが起動し直す（1 分ほど使えなくなることがある）。控えてある `.env` も新しくする。

| 値                                                   | `.env` を書き換えるほかに要ること                                                                                                                                                                                                                                                                                                                                 |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POSTGRES_PASSWORD`                                  | 先に DB のパスワードを変える（下）。`.env` は初めて起動したときにしか DB に反映されない                                                                                                                                                                                                                                                                           |
| `API_DB_PASSWORD`・`WORKER_DB_PASSWORD`              | なし                                                                                                                                                                                                                                                                                                                                                              |
| `S3_ADMIN_SECRET_ACCESS_KEY`・`S3_SECRET_ACCESS_KEY` | なし                                                                                                                                                                                                                                                                                                                                                              |
| `WEB_READER_SECRET`                                  | なし                                                                                                                                                                                                                                                                                                                                                              |
| `METRICS_TOKEN`                                      | 監視のマシンの `monitoring/.env` も同じ値にして、そこで `docker compose up -d --force-recreate` する                                                                                                                                                                                                                                                              |
| `SETTINGS_SECRET`                                    | 管理画面で決めた SMTP のパスワードと SSO のクライアントシークレットを、起動し直したあとに入力し直す。Webhook は、送り先ごとに「署名の値を交換」を押し、新しい値を受け取るシステムに設定する。それまでは、メールの送信、SSO のログイン、Webhook の送信が止まる。先に管理者でログインしておく。ログインできなくなったら、上の「メールを使わずにログインする」で入る |
| `SMTP_URL`・`OIDC_CLIENT_SECRET`                     | メールのサーバーと ID プロバイダーで発行し直した値を書く。管理画面で決めているなら、管理画面で入力し直す（`.env` は変えない）                                                                                                                                                                                                                                     |

`POSTGRES_PASSWORD` は、次のコマンドで新しい値を 2 回入力して変える。SQL に値を書くとログや統計に残ることがあるので、`alter user` は使わない。

```bash
docker compose exec postgres psql -U knowledge -c '\password'
```

利用者が発行した API トークンが漏れたときは、本人が「AI とつなぐ（MCP）」の画面で失効させる。本人ができなければ、管理画面でその人の「ログインとトークンを失効」を押すと、その人のトークンもログインもすべてすぐに使えなくなる。漏れた先を調べる間、その人の利用も止めるなら、続けて無効にする。無効にするだけだと、有効に戻したときに前のトークンがまた使える。

## 意味検索（任意）

ジョブ処理は、公開中のノートを節に分けて埋め込み、意味検索の索引を作る。API は、おすすめの検索
（`GET /search` と MCP の `search_notes` の `match=hybrid`）で検索語を埋め込み、その索引を探す。
埋め込みは社内で動かす [TEI（text-embeddings-inference）](https://github.com/huggingface/text-embeddings-inference)の `POST /embed` で作る。
TEI を用意しなければ埋め込みを作らず、全文検索だけで動く（おすすめの検索も全文検索だけで返す）。この compose には TEI を入れていない
（モデルを取りに行くネットワークか、モデルを置いたディレクトリが要るため）。

- モデルは [cl-nagoya/ruri-v3-130m](https://huggingface.co/cl-nagoya/ruri-v3-130m)（512 次元）のリビジョン `e3114c6ee10dbab8b4b235fbc6dcf9dd4d5ac1a6`、TEI は CPU のイメージ `cpu-1.10.1`（ModernBERT の構成なので v1.7.0 以降が要る）。この組で、Sentence Transformers と同じベクトルを返すこと（固定の入力でコサイン類似度 1 − 10⁻⁷ 以上）と、おすすめの検索の値を確かめた（走らせ方は `.claude/skills/verify-knowledge/features/semantic-index.md` の「本物のモデル」）
- TEI は次のように起動する。イメージはダイジェストで、モデルはコミットで固定する（モデルが黙って変わると、違うモデルの埋め込みが混ざる）。モデル（約 530 MB）は初回に Hugging Face から `/data`（ボリューム）に取得する。取りに行けないネットワークでは、取得済みのモデルのディレクトリを `-v <ディレクトリ>:/model:ro` で置いて `--model-id /model` で起動する（`--revision` は付けず、設定のリビジョンにはそのディレクトリのリビジョンを入れる）

  ```bash
  docker run -d --name tei --restart unless-stopped -p 8080:80 -v tei-data:/data \
    ghcr.io/huggingface/text-embeddings-inference:cpu-1.10.1@sha256:65757d88b73e0a897d63716e4069116e90789b3dd7524dab420133f175e3718f \
    --model-id cl-nagoya/ruri-v3-130m --revision e3114c6ee10dbab8b4b235fbc6dcf9dd4d5ac1a6 --max-batch-tokens 1024 --json-output
  ```

- `--max-batch-tokens 1024` を付ける。TEI は起動の直後に、この値の長さの入力でモデルを暖める。既定（16384、モデルの最大の 8192 トークンで暖める）では 4 コアの CPU で約 80 秒かかり、その間はメモリーを 9〜11 GB 使う。1024 なら暖めは約 3 秒、メモリーの最大は約 0.9 GB で、暖めたあと（約 0.8 GB）とほとんど変わらない（2026-12-19 に測った。4096 で 3.2 GB、2048 で 1.5 GB）。返すベクトルは既定のときと同じ（固定の入力でコサイン類似度 0.9999999 以上）。1024 トークンより長い入力は末尾が切り詰められる。日本語の節は題と見出しを含めて 500 トークン前後なので当たらない。節の 800 文字の上限は本文だけを文字数で数えるので、題と見出しの階層がとても長い節や、語彙にない文字（ハングル・拡張漢字・絵文字など。1 文字が 3〜4 トークンになる）の多い節では、本文の末尾が埋め込みから落ちる。458 トークンの入力 4 件ずつを同時に 8 本送り続けても、メモリーは約 0.9 GB だった
- プーリング（平均）は TEI がモデルの設定から読み、正規化と長すぎる入力の切り詰めはジョブ処理が要求ごとに頼む。1 回に送るのは 32 件までなので、TEI の `--max-client-batch-size` は既定（32）のままでよい
- 管理画面の「全体設定」の「意味検索」に TEI の URL（例 `http://tei.internal:8080`）を入れ、「接続を確認」で確かめてから保存する。モデルの名前・リビジョン・類似度の下限には、上のモデルの値が初めから入っている。別のモデルを使うなら、TEI の `--model-id` と `--revision` と同じものを入れ、下限は評価をやり直して決める。起動し直さなくても、次の 1 分のジョブが索引を作り始める
- 構成をファイルで管理するなら、画面の代わりに `.env` に `EMBEDDING_URL`・`EMBEDDING_MODEL`・`EMBEDDING_MODEL_REVISION`・`EMBEDDING_MIN_SIMILARITY`（ruri-v3-130m は `0.82`）を書いて `docker compose up -d` で起動し直す。`.env` の値は画面の設定より優先し、画面では変えられなくなる。`EMBEDDING_URL` だけを書くと、API もジョブ処理も起動しない
- API は検索語の埋め込みを 1 秒まで待ち、超えるか TEI が失敗したら全文検索だけで返す（応答の `semanticSearch` が `unavailable`）。新しいモデルの世代を作り終えるまでも全文検索だけで返す。4 コアの CPU の TEI では検索語 1 つの推論が p50 約 40 ms で、おすすめの検索の時間の大半は TEI の推論（CPU）。同時に 16 件でも p95 0.6 秒前後で、上限には届かなかった
- 初めて設定したときと、モデルかリビジョンを変えたとき（前のものに戻したときも）は、ジョブ処理がすべての公開中のノートを 1 分ごとに 50 件ずつ作り直す。作り終えるまでは、作り終えた前の世代の行も残る
- 埋め込みに 5 回続けて失敗したノートは隔離して、自動では試さない（全文検索では見つかる）。使えるようになったかと、隔離したノートは、管理画面の「配信の状態」（`/admin/deliveries`）の「意味検索」で見て、原因を直してから 1 件ずつ再実行する。TEI 全体が止まっている間は隔離しない
- 社内の本文と検索語を送るので、TEI は社内のネットワークに置く。API とジョブ処理は本文と検索語をログに出さない

## 送信先を限る（任意）

管理画面で決めた Webhook の送り先には変更があったことを、意味検索の推論サーバーにはノートの文と検索した言葉を、knowledge のサーバーから送る。管理者のセッションを奪われたときに、ノートの文を外へ送らせたり、ネットワークの中へ要求を送らせたりしないよう、送ってよいホストを `.env` で決めておける。

```bash
OUTBOUND_ALLOWED_HOSTS=search.example.com,tei.internal
```

- ホストの名前か IP アドレスを、カンマで区切って書く。`https://` やポートを付けるか `*` を使うと、API もジョブ処理も起動しない。ポートは限らない
- 書いた名前とそのまま一致するホストだけを許す。`example.com` と書いても `search.example.com` は許さない
- 空なら限らない。最後の 1 つを外して空にすると、どこへでも送れるようになる。どこへも送らせないなら、`none` のように、実在しない名前を 1 つ書く
- 実データを入れるなら、使う送り先だけを書いておくことを勧める
- 決めるときと送るときの両方で照合する。`.env` からホストを外して（最後の 1 つなら `none` に替えて）`docker compose up -d` を実行すると、前に決めた送り先にも送らなくなる。Webhook は管理画面の「Webhook」に「サーバーの設定で許可されていないホスト」と出て、おすすめの検索は全文検索だけになる（わけはジョブ処理のログに出る）
- `.env` の `EMBEDDING_URL` は、書かなくても許す。SMTP サーバーと SSO の発行者は、管理画面で決めても限らない
- どちらの送り先でも、応答の転送（3xx）には従わず、失敗にする

使わない機能は、送り先を決めなければ動かない。Webhook は送り先がないとき、意味検索は推論サーバーの URL が空のとき、外へ何も送らない。

## 添付した HTML の表示

添付した HTML（レポートやスライド）は、画面から切り離した枠の中で、スクリプトごと動く。読む人のセッションとほかのノートには届かないが、スクリプトがあれば、その HTML の中身と読んだ人の接続元を外へ送れる。グラフなどの部品を読み込む CDN にも、読んだ人の接続元が伝わる（受け入れている危険は `SECURITY.md`）。

外への通信を許さないなら、`.env` に次を書いて `docker compose up -d` を実行する。

```bash
HTML_ATTACHMENT_SCRIPTS=false
```

- スクリプトを動かさず、外からも何も読み込まない。開いても押しても外へ接続しないことを、Chromium で確かめている。文章・表と、HTML に埋め込んだ画像と見た目の指定は、そのまま表示する
- スクリプトで描くグラフ、ボタン、スライドの送りは動かない。スクリプトのある HTML には、止めてあることを枠の下に出す。外部へのリンクは押しても何も起きず、ページの中の節へのリンク（`<a href="#…">`）だけが動く。HTML はダウンロードできるので、信頼できるものなら手元で開ける
- 前に添付した HTML にも、次に開いたときから効く。すでに開いてあるページでは、読み込み直すまで動き続ける

## Word と PowerPoint の表示

ジョブ処理が `gotenberg` で PDF に変換し、アップロードから 1 分ほどで、カードに表紙が出てビューアで読めるようになる。設定は要らない。
イメージのダウンロードは約 430 MB、展開すると約 1.5 GB。メモリーは待っているあいだ約 150 MB で、2 GB を上限にしている。

- 変換できなかったファイルは変換し直さない。60 秒で終わらないか、途中で `gotenberg` が落ちたファイルは、次の回から後ろに回して試し直し、3 回目で変換できないファイルにする（`docker compose logs worker` に「変換が途中で切れた（3 回目なので、変換できないファイルにした）」と添付ファイルの ID が出る）
- `gotenberg` のメモリー不足など、ファイルのせいでない原因で変換できなかったときは、原因を直してから次の SQL で記録を消すと、次の 1 分で変換し直す

  ```bash
  docker compose exec postgres psql -U knowledge -d knowledge \
    -c 'update attachments set preview_failures = 0' \
    -c 'delete from attachment_previews where pdf_storage_key is null'
  ```

- `gotenberg` が止まっている間のファイルは「プレビューを準備中」のままで、動き出すと変換する。ダウンロードはいつでもできる

## 添付ファイルの中身の読み取り

ジョブ処理が `reader` に 1 件ずつ渡し、アップロードから 1 分ほどで、中身を検索できるようになる。設定は要らない。
`reader` は `worker` と同じイメージで、鍵などの設定を何も渡さずに動かす。`compose.yaml` を直すときも、環境変数やボリュームを足さない。メモリーは待っているあいだ約 190 MB で、3 GB を上限にしている。

- 読めなかったファイルは読み直さない。途中で `reader` が落ちたファイルは、次の回から後ろに回して試し直し、3 回目で読めないファイルにする（`docker compose logs worker` に「読んでいる途中で切れた（3 回目なので、読めないファイルにした）」と添付ファイルの ID が出る）。変換した PDF なら、変換できないファイルにする
- サーバーのメモリー不足など、ファイルのせいでない原因で読めなかったときは、原因を直してから次の SQL で記録を消すと、次の 1 分で読み直す

  ```bash
  docker compose exec postgres psql -U knowledge -d knowledge \
    -c 'update attachments set content_failures = 0, content_read_at = null where content_read_at is not null and extracted_text is null'
  ```

- `reader` が止まっている間のファイルは、動き出すと読む。ダウンロードはいつでもできる

## 監視する

knowledge は自分が止まったことを知らせない。`monitoring/` の Prometheus（計測をためる）と Grafana（グラフと知らせのメール）を、knowledge とは別のマシンで動かす。knowledge のサーバーごと止まったときにも知らせられるようにするため。計測は、監視のマシンから `/metrics` へ読みに行く。knowledge から送り込む形にすると、認証のない Prometheus の受け口を開けることになるため。

次のことがあると、`ALERT_EMAILS` にメールが届く。直ったときにも届く。条件は `monitoring/grafana/provisioning/alerting/knowledge.yaml` で決めている。

| 知らせ                         | 条件                                                                                       |
| ------------------------------ | ------------------------------------------------------------------------------------------ |
| knowledge が使えない           | 下の `/health/ready` が 2 分のあいだ 200 にならない                                        |
| knowledge の計測が読めない     | 10 分のあいだ計測を読めない                                                                |
| API の失敗が続いている         | 500 番台の応答が 10 分に 5 回を超える                                                      |
| ディスクが足りなくなる         | 使用率が 85% を超える                                                                      |
| 証明書の期限が近い             | 残りが 14 日を切る                                                                         |
| 配れなかったイベントがある     | 検索やフィードへの反映が隔離されたまま残っている                                           |
| ジョブの失敗が続いている       | 同じジョブが 1 時間に 3 回以上失敗した                                                     |
| 通知のメールを送れない         | SMTP サーバーに渡せない失敗が 10 分に 3 回以上で、10 分続く                                |
| バックアップが取れていない     | 最後に取れてから 30 時間を過ぎたか、一度も取れていない                                     |
| ログインの失敗が増えた         | 断ったログイン（コードの間違い、止めたあとの試行、使えないリンク）が 10 分に 20 回を超える |
| 1 回限りのリンクでログインした | サーバーで発行したリンク（上の「メールを使わずにログインする」）で、だれかがログインした   |

### 用意する

1. knowledge のサーバーで、計測を読めるようにする。`.env` に次の 3 つを書き、`docker compose up -d` し直す。

   ```bash
   COMPOSE_PROFILES=monitoring
   OTEL_EXPORTER_OTLP_ENDPOINT=http://otel-collector:4318
   METRICS_TOKEN=<openssl rand -hex 32 の結果>
   ```

   `https://<SITE_ADDRESS>/metrics` から、`METRICS_TOKEN` を付けたときだけ計測を読める。新しいポートは開かない。計測には件数と時間だけが入り、利用者・ノート・検索語は入らない。

   計測を集める `otel-collector` は、ディスクの使用率を調べるために、サーバーのだれでも読めるファイルを読める。`.env` と `certs/` をだれでも読めるまま置いているなら、`chmod 600 .env` と `chmod 700 certs` で閉じておく。

2. 監視のマシンで Prometheus と Grafana を起動する。配布物の `monitoring/` だけがあればよい。

   ```bash
   cd monitoring
   install -m 600 .env.example .env   # 値を埋める。METRICS_TOKEN は 1 と同じ値
   mkdir -p ca            # knowledge の証明書を社内の CA が発行しているなら、その CA の証明書を ca.pem として置く
   docker compose up -d
   ```

3. `http://<監視のマシン>:3001/` を開き、`admin` と `GRAFANA_ADMIN_PASSWORD` でログインする。「knowledge の状態」が開き、「いま使えるか」が「✓ 使える」になっていればよい。
4. 知らせが届くことを確かめる。knowledge のサーバーで `docker compose stop worker` を実行し、10 分ほど待つとメールが届く。届いたら `docker compose start worker` で戻す。

Grafana は HTTP で開くので、社内のネットワークからだけつながるようにする。計測は 90 日残る。

### ほかの監視ツールを使う

すでに監視ツールがあるなら、`monitoring/` は使わなくてよい。次の URL を 1 分おきに開き、200 でないか 10 秒応答がないのが 2〜3 回続いたら知らせる設定にする。ログインは要らない。

```
https://<SITE_ADDRESS>/api/v1/health/ready
```

`/api/v1/health` は API のプロセスが動いているかだけを返すので、監視には使わない（DB が止まっていても 200 を返す）。
OpenTelemetry の計測を受け取れるツールなら、`OTEL_EXPORTER_OTLP_ENDPOINT` にその OTLP（HTTP）の宛先を書けば、API とジョブ処理の計測をそのまま送れる。

### 「使えない」と知らされたら

`/health/ready` は、前段・画面・API を通って、DB とストレージを読めること、ジョブ処理が 5 分以内に動いたこと、検索やフィードへの反映が 5 分より長く滞っていないことを確かめ、どれかがだめなら 503 を返す。
どこが使えないかは応答に出さない。サーバーで `docker compose ps` と `docker compose logs --since 10m api` を見る（`{part} を使えない` の行の `part` が `database`・`storage`・`processing`（ジョブ処理）・`events`（イベントの配信））。続きは下の「障害を調べる」。

### ログインについて知らされたら

だれのことかは、知らせには書かない。管理画面の「監査ログ」で調べる。

1. 知らせの来る 24 時間前からの行を見る。「ログインを一時停止」なら狙われた人、「サーバーで発行したリンクでログイン」なら入った人が分かる。一時停止の行は、その人のログインを止めたときに 1 回だけ残る。どちらもなければ、いない人のアドレスか、いろいろな人のアドレスで少しずつ試されている。ふつうのログインは監査ログに残らないので、だれも入られていないとは限らない。知らせの来たころにログインした人を次のコマンドで調べ、2 と同じように確かめる。

   ```bash
   docker compose exec postgres psql -U knowledge -d knowledge -c "select u.handle, i.provider, i.last_login_at from user_identities i join users u on u.id = i.user_id where i.last_login_at > now() - interval '1 day' order by 3 desc"
   ```

2. 同じ人の行に、覚えのない「SSO のアカウントと連携」「API トークンを発行」「公開ノートをまとめて書き出し」がないかを見て、本人に、メール以外の方法で確かめる。
3. 覚えがなければ、管理画面のユーザーの一覧でその人を検索し、「ログインとトークンを失効」を押す。メールか ID プロバイダーのアカウントも乗っ取られていることがあるので、そちらの対処が終わるまでは「無効にする」。
4. 覚えのないリンクでのログインは、サーバーで `docker compose` を実行できる人のしわざなので、サーバーの利用者と、上の「秘密の値を替える」の値も調べる。

ログインを止めるのは、最初の間違いから 24 時間。本人が急ぐときは、SSO でログインしてもらう。管理者なら、1 回限りのリンクでもログインできる。

監視を入れていなくても、監査ログには残る。

## ログを見る

各サービスは 1 件 1 行の JSON を標準出力（警告以上は標準エラー）に出す。

```bash
docker compose logs -f api worker web
```

ログはサービスごとに 50 MB × 5 個までで、超えると古いものから消える（`compose.yaml` の `x-logging`）。新しい版に上げるなどでコンテナを作り直したときも、前のコンテナのログは消える。障害を調べている途中なら、先に `docker compose logs --no-color > logs.txt` で取っておく。

API とジョブ処理は、DB の失敗に入ったノートの本文・検索語・SQL の引数と、メールの失敗に入った宛先をログに書かない。PostgreSQL も、失敗した行の中身を書かない設定にしている。

API は要求ごとに 1 行（`logger` が `api.request`）を出し、応答の `x-request-id` と同じ値を、その要求のほかのログにも付ける。
画面にエラーの番号が出ていれば、`docker compose logs web` からその番号（`digest`）で探す。同じ原因の失敗は同じ番号になる。Next.js 自身も同じエラーを複数行の文字で書くので、JSON の行（`logger` が `web.request`）を見る。
ほかの失敗の問い合わせでは、ブラウザーの開発者ツールの「ネットワーク」で失敗した要求の `x-request-id` を見てもらい、その値でログを探す。

```bash
docker compose logs --no-log-prefix api | grep <x-request-id の値>
# 500 番台を返した要求
docker compose logs --no-log-prefix api | jq -c -R 'fromjson? | select(.properties.status >= 500)'
# 1 秒より長くかかった要求
docker compose logs --no-log-prefix api | jq -c -R 'fromjson? | select(.properties.ms > 1000)'
```

## 障害を調べる

まず、どこが止まっているかを見る。

```bash
docker compose ps
curl -sS -m 10 -w '\n%{http_code}\n' https://<SITE_ADDRESS>/api/v1/health/ready
docker compose logs --since 10m --no-log-prefix api | grep 'を使えない'
```

| 見えたこと                               | 次に見ること                                                                                                                            |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| 応答がない・証明書のエラー               | `docker compose logs --since 10m caddy`。証明書の期限（`openssl x509 -enddate -noout -in certs/cert.pem`）                              |
| 502                                      | `web` が起動していない（ブラウザーでは「ただいま利用できません」）。`docker compose logs --since 10m web`                               |
| 500（本文は `Internal Server Error`）    | 画面が `api` につなげない。`docker compose logs --since 10m migrate api`                                                                |
| `part` が `database`                     | `docker compose logs --since 10m postgres`。ディスクの空き（`df -h`）                                                                   |
| `part` が `storage`                      | `docker compose logs --since 10m versitygw`。ディスクの空き（`df -h`）                                                                  |
| `part` が `processing`（ジョブ処理）     | `docker compose logs --since 10m worker` の `ジョブ … が失敗した`。止まっていれば `docker compose restart worker`                       |
| `part` が `events`（イベントの配信）     | `docker compose logs --since 10m worker` と、管理者の画面 `/admin/deliveries`。多くのノートを一度に公開したあとなら、減っているかを待つ |
| 200 が返るのに一部の人・画面だけ失敗する | 「ログを見る」の番号（`digest`）か `x-request-id` で探す                                                                                |

サービスを再起動しても直らないときは、再起動を繰り返す前にログを取っておく。

### 遅いとき

目安は、画面と API の応答が中央値で 200 ミリ秒、おすすめの検索（意味検索を使うとき）が 95 パーセンタイルで 500 ミリ秒。意味検索がこれに収まるのは、ノート 1 万件ほどまでの見込み。

どの API が遅いかを要求ごとのログで見つける。経路ごとの件数・中央値・最大（ミリ秒）を、遅い順に出す。

```bash
docker compose logs --since 1h --no-log-prefix api \
  | jq -R 'fromjson? | select(.logger == "api.request") | .properties' \
  | jq -r -s 'group_by(.method + .route) | map(sort_by(.ms) | [.[0].method, .[0].route, length, .[length / 2 | floor].ms, .[-1].ms])
      | sort_by(-.[3])[:20][] | @tsv'
```

次に、時間のかかっている SQL を見つける。前に数を消したときからの合計で、合計の時間が長い順に出す。`create extension` は 2 回目からは何もしない。

```bash
docker compose exec -T postgres psql -U knowledge <<'SQL'
create extension if not exists pg_stat_statements;
select calls, round(mean_exec_time) as mean_ms, round(max_exec_time) as max_ms,
       round(total_exec_time / 1000) as total_s, left(regexp_replace(query, '\s+', ' ', 'g'), 160) as query
from pg_stat_statements
where dbid = (select oid from pg_database where datname = current_database())
order by total_exec_time desc limit 20;
SQL
```

直したあとの値を見るには、`select pg_stat_statements_reset();` で数を消してから使ってもらう。いま動いていて終わらない SQL は `select pid, now() - query_start as elapsed, left(query, 160) from pg_stat_activity where state = 'active' and pid <> pg_backend_pid() order by elapsed desc;` で見る。

## データ

DB は `postgres-data`、添付ファイルは `object-data` のボリュームにある。ストレージのアカウント（`storage-accounts`）は起動のたびに作り直すので、取っておかなくてよい。
`docker compose down` ではボリュームは消えない。`down -v` は全データを消すので使わない。

### バックアップ

`backup.sh` は、動かしたまま DB と添付ファイルを `<置き場>/<日時>/` に書き出す（`db.dump` と `objects.tar`）。毎日 1 回、cron などで動かす。

```bash
# crontab の例（毎日 3 時に取り、14 日より古いものを消す）
0 3 * * * /opt/knowledge/backup.sh /backup/knowledge 14
```

- **置き場は別のマシンかディスクにする。** 同じディスクに置くと、ディスクの故障で一緒に失う。非公開のノートも入るので、下の手順で暗号化し、読める人を絞る
- **サーバーの管理者とは別の権限で守った写しを持つ。** サーバーを乗っ取られると、サーバーから書ける置き場のバックアップも消されたり、差し替えられたりする。別の管理者のマシンから取りに行くか、一定の期間は消せない（WORM などの）置き場に写す
- 毎回すべてを書き出す。残す日数を渡すと、新しいものが取れたあとで、それより古いものを消す。渡さなければ何も消さない（上の「新しい版に上げる」で取るときなど）
- 管理画面で利用状況の記録の保存期間を決めても、消す前に取ったバックアップには古い記録が残る。バックアップを残す日数は、保存期間より短くする
- 写すあいだに替えた人のアイコンは欠けることがあり、戻すと頭文字の表示になる
- 失敗すると 0 以外で終わり、できかけのものは残さない。監視（上の「監視する」）を入れていれば、取れていない日が続いたときにメールが届く。入れていなければ、cron の失敗の知らせを受け取れるようにしておく
- `backup.sh` を使わず、サーバーごと写すなどほかの仕組みで取るなら、取れたあとに `./record-backup.sh` を実行する。実行しないと、取れていないという知らせが届き続ける
- `.env`・`certs/`・`ca/`・`backup-key.asc` は入らない。秘密の値を含むので、パスワードの管理の仕組みなどに別に控える

#### 暗号化する

`backup.sh` の隣に公開鍵 `backup-key.asc` を置くと、暗号化して `db.dump.gpg` と `objects.tar.gpg` を書き出す。読むための秘密鍵はサーバーに要らないので、サーバーや置き場から漏れても中身は読めない。鍵は、サーバーではない、管理者の手元のマシンで作る（GnuPG 2.2 以上）。

```bash
gpg --quick-generate-key 'knowledge backup' default default never   # パスフレーズを決める
gpg --armor --export 'knowledge backup' > backup-key.asc            # サーバーの /opt/knowledge/ に置く
gpg --armor --export-secret-keys 'knowledge backup' > backup-secret.asc
```

`backup-secret.asc` とパスフレーズは、サーバーとバックアップの置き場のどちらとも別のところ（パスワードの管理の仕組みなど）に、2 人以上が取り出せるように控える。**失うと、バックアップを二度と読めない。** 鍵を替えても、前の鍵で取ったバックアップが残っているあいだは、前の秘密鍵を捨てない。

### 戻す

`restore.sh` は、いまの中身を、バックアップを取ったときの中身に置き換える。添付ファイルは、バックアップにあるものを書き戻し、ほかは消さない。
新しいサーバーに戻すときも同じ手順で、先に `.env`・`certs/`・`ca/`・`backup-key.asc` を置く（`backup-key.asc` を忘れると、次のバックアップから暗号化されない）。knowledge は、バックアップを取ったときと同じか、それより新しい版にする。

暗号化したバックアップは、秘密鍵のある手元のマシンで先に復号し、`db.dump` と `objects.tar` をサーバーに送る。秘密鍵はサーバーに置かない。復号したものは、戻し終わったら消す。

```bash
umask 077    # 非公開のノートも入るので、自分だけが読めるようにする
for name in db.dump objects.tar; do gpg --output "$name" --decrypt "$name.gpg"; done
```

サーバーで戻す。

```bash
cd /opt/knowledge
./restore.sh /backup/knowledge/20270101-030000
```

画面・API・ジョブ処理を止め、新しい DB に戻してから、いまの DB と入れ替える。途中で失敗しても、いまの DB はそのまま残る（添付ファイルは書き戻したところまで残るが、害はない）。やめるなら `docker compose up -d` で動かし直す。
終わると、したことと件数、戻した時点、かかった時間が出る。**障害の記録に写しておく。** 画面・API・ジョブ処理は、次の確認が済むまで止まったままにしてある。

バックアップのあとにした失効や制限が元に戻ると危ないので、入れ替える前に、戻す前の DB と比べて次のことをする。

| もの                                                                                  | 比べられるとき（同じサーバー）                                     | 比べられないとき（新しいサーバー） |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ---------------------------------- |
| ログイン、API トークン                                                                | すべて使えなくする                                                 | 同じ                               |
| まだ送っていない通知のメールと、今週の週次のお知らせ                                  | 送らない（週次は、送り終えた人にだけ送らない）                     | 送らない                           |
| 無効にした人、管理者から外した人                                                      | 無効・外したままにする                                             | **元に戻る**                       |
| あとから公開範囲を狭くしたか、削除したノートと本                                      | 非公開にする。要るものは、持ち主が公開し直す                       | **元に戻る**                       |
| プロフィールのメールアドレス                                                          | 両方で公開していた場合だけ公開する                                 | 本人と管理者のみにする             |
| 外した共同編集者                                                                      | 外したままにする                                                   | **元に戻る**                       |
| 管理画面で決めたログイン・メール・SSO・意味検索・利用状況の記録の設定と、メールの文面 | 戻す前のものにそろえる                                             | **元に戻る**                       |
| Webhook                                                                               | 戻す前のものにそろえる。登録した人がバックアップにいないものは消す | すべて消す                         |
| 監査ログ                                                                              | 戻す前の DB から足す                                               | バックアップのときまで             |

公開範囲を広げた操作は写さない。削除したコメントと、引き継いだノートの持ち主は、どちらの場合も元に戻る（引き継ぎは、管理画面でやり直す）。戻したあとに有効な管理者が 1 人もいなければ、いまの `.env` の `ADMIN_EMAILS` の人が、ログインしたときに管理者になる。

「元に戻る」があるときは、使い始める前に、サーバーに届く人をファイアウォールなどで管理者だけに絞ってから `docker compose up -d` で動かし、管理画面で次を直す。

1. バックアップのあとに辞めた人や、止めた人を、無効にする
2. 管理者の一覧に、外したはずの人がいないか
3. 全体設定の、ログインを許すドメイン、メール・SSO・意味検索の送り先、利用状況の記録の残し方が、いまの正しい値か
4. 公開範囲を狭くした覚えのある人に、ノートを確かめてもらう

よければ使い始める。

```bash
docker compose up -d
```

- ノートを開いて、本文と画像が見えることを確かめる
- `GET /changes` でノートの写しを持つほかのシステムがあれば、覚えている `cursor` を捨てて、最初から読み直す（変更の連番もバックアップのときに戻るので、続きから読むと、戻したあとの変更が抜ける）
- 「全体設定」の「全般」でプロフィールのメールアドレスの公開範囲を確認する。バックアップと戻す前の DB の両方で公開を確認できた場合だけ、ログインした全員に公開される
- 戻す前の DB は `knowledge_before_<日時>` の名前で残る。バックアップのあとに書かれたノートが要るなら、ここから取り出せる。非公開のノートも入っているので、要らなくなったら消す

  ```bash
  docker compose exec postgres dropdb -U knowledge knowledge_before_<日時>
  ```

#### 別のバックアップに戻し直すとき

1 回目に戻したあとの DB と比べると、そのあいだに作ったノートを「消した」とみなして非公開にしてしまう。1 回目の前の DB を、比べる相手に渡す。

```bash
./restore.sh /backup/knowledge/20270103-030000 knowledge_before_<日時>
```

1 回目に戻したあとで使い始めていたなら、それからした無効化・管理者を外す操作・公開範囲の変更・設定の変更は写らない。使い始める前に、もう一度行う。何をしたかは、2 回目に戻す前の DB の監査ログに残っている。

#### 戻す前の DB と比べられないとき

戻す前の DB が壊れていて読めないときや、版が違いすぎて「安全な状態にできなかった」と出て止まったときは、`none` を渡すと、比べずに戻す。表の「比べられないとき」の扱いになるので、上の 4 つを必ず確かめる。

```bash
./restore.sh /backup/knowledge/20270101-030000 none
```

**サーバーを乗っ取られたおそれがあるときも `none` を渡す。** 戻す前の DB も書き換えられているかもしれず、そこから設定や Webhook を写すと、攻撃した人の送り先が残る。乗っ取られたサーバーは調べるために残し、新しいサーバーに、乗っ取られる前に取った写し（別の権限で守っていたもの）を戻すほうがよい。`.env` の秘密の値もすべて替える（上の「秘密の値を替える」）。

#### 戻す練習をする

いざというときに戻せるよう、使い始める前と、そのあとも半年に 1 回ほど、別のマシンで戻してみる。本物の利用者にメールや Webhook が飛ばないよう、外のネットワークにつながらないマシンで行う。イメージは先に取っておく（`docker compose pull`）。
`restore.sh` が出す「戻した時点」と「かかった時間」を控え、失ってよい時間と、止まってよい時間に収まっているかを見る。終わったら `docker compose down -v` で、そのマシンの中身を消す。

### 添付ファイルの本体がないとき

`docker compose logs worker` に「添付ファイル（ID）の本体がストレージにない」と出たら、DB に記録のある添付ファイルが `versitygw` にない。そのファイルは表示もダウンロードもできない。3 回目（最初の失敗から 2 分ほど）で、読めないファイル（Word と PowerPoint は変換できないファイル）にして、ログに出さなくなる。
本体を `objects.tar` から書き戻したら、次の SQL で記録を消すと、次の 1 分で読み直し、変換し直す。

```bash
docker compose exec postgres psql -U knowledge -d knowledge \
  -c 'update attachments set content_failures = 0, content_read_at = null where content_read_at is not null and extracted_text is null' \
  -c 'update attachments set preview_failures = 0' \
  -c 'delete from attachment_previews where pdf_storage_key is null'
```

## メールの送信元

ログインのコードが迷惑メールに入ると、だれもログインできない。差出人のドメインの DNS に次を設定してあるか、メールの管理者に確かめる。

- SPF：SMTP サーバー（外へ送り出すサーバー）からの送信を許す
- DKIM：送り出すサーバーが署名し、公開鍵を DNS に置く
- DMARC：SPF か DKIM のドメインが 差出人のドメインとそろっている

使い始める前に自分あてにコードを送り、届いたメールのヘッダーの `Authentication-Results` が `spf=pass`・`dkim=pass`・`dmarc=pass` になっているかを見る。社内のサーバーだけで届くメールには、この結果が付かないことがある。
