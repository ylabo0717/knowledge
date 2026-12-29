# 開発の手引き / Contributing

**現在、プルリクエストは受け付けていません。** 不具合は Issue で報告できますが、返信や修正はお約束できません。脆弱性を見つけた場合は Issue に投稿せず、[SECURITY.md](./SECURITY.md) の手順で非公開で報告してください。

Apache License 2.0 の範囲でリポジトリをフォークし、自由に変更できます。この文書ではローカル環境で開発する手順と、新しいバージョンをリリースする手順を説明します。プロジェクトの構成と開発のルールは [CLAUDE.md](./CLAUDE.md) に、設計の理由は該当するコードのコメントに記載しています。

**This project does not accept pull requests at the moment.** You can report bugs as issues, but replies and fixes are not guaranteed. Report vulnerabilities as described in [SECURITY.md](./SECURITY.md), not in an issue. You are free to fork and modify the code under the Apache License 2.0.

## 開発環境を起動する

コードの変更をすぐに確認しながら開発するには、Docker でミドルウェアだけを起動し、アプリ本体はホスト上で `pnpm dev` を使って起動します。アプリのコンテナも同じポートを使うため、同時には起動しないでください。

Node.js 26（`.nvmrc`）、pnpm 10、Docker、[jq](https://jqlang.org/download/)、[gitleaks](https://github.com/gitleaks/gitleaks#installing) を用意してください。jq は CI のレビュー判定のテストに、gitleaks はコミット前に秘密情報が含まれていないかを検査するために使います。

```bash
pnpm install
cp .env.example .env
docker compose up -d postgres versitygw create-bucket mailpit gotenberg
pnpm --filter @knowledge/db db:migrate
pnpm dev
```

- アプリの画面は http://localhost:3000 で開けます。
- API のベース URL は http://localhost:8787/api/v1 です。
- ログインコードや通知のメールは http://localhost:8025 で確認できます。
- データは Compose プロジェクト `knowledge-dev` のボリュームに保存されます。複数のフォルダーにリポジトリをクローンしても、初期設定では同じデータを使います。データを分けるには、フォルダーごとに `COMPOSE_PROJECT_NAME` に異なる名前を指定してください。プロジェクト名を変えてもポートは同じなので、複数の環境を同時には起動できません。

ローカル環境で SSO を試すには、別のターミナルでテスト用の ID プロバイダーを起動します。

```bash
apps/worker/node_modules/.bin/tsx .claude/skills/verify-knowledge/scripts/fake-idp.mts 18090 http://localhost:3000
```

管理画面の「全体設定」から「SSO」を開き、次の値を入力します。ファイルで設定する場合は、同じ値を `.env` に記入して `pnpm dev` を再実行します。

```dotenv
OIDC_ISSUER=http://127.0.0.1:18090
OIDC_CLIENT_ID=knowledge
OIDC_CLIENT_SECRET=fake-idp-secret
OIDC_TRUST_EMAIL=true
```

ログイン画面で「SSO でログイン」を押し、一覧からユーザーを選ぶと、そのユーザーとしてログインできます。

`pnpm install` を実行すると Git フック（[lefthook.yml](./lefthook.yml)）もインストールされます。コミット前には変更したファイルを Biome と gitleaks で検査し、push 前には `pnpm check` を実行します。Claude Code や Codex から push する場合は、[CLAUDE.md](./CLAUDE.md) で求められているレビュー（形式検証や `/code-review` など）の記録があるかも確認します。

## テストの準備

配布とバックアップのテストは本番の Linux と同じ GNU tar と GNU date を使う。macOS で Homebrew を使う場合は、次のようにテスト用のシェルで切り替える。

```bash
brew install gnu-tar coreutils
export PATH="$(brew --prefix gnu-tar)/libexec/gnubin:$(brew --prefix coreutils)/libexec/gnubin:$PATH"
```

## よく使うコマンド

| コマンド                                  | 用途                                                                                               |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `pnpm check`                              | lint、型検査、テスト、依存関係の向きと未使用コードの検査をまとめて実行する                         |
| `pnpm test`                               | テストを実行する                                                                                   |
| `pnpm --filter @knowledge/e2e e2e`        | 主な操作の E2E テストを実行する。起動手順は [CLAUDE.md の「コマンド」](./CLAUDE.md#コマンド)を参照 |
| `pnpm unused`                             | 未使用のファイル、export、依存関係を検出する                                                       |
| `pnpm depcheck`                           | 依存関係の向きを検査し、中核のコードが外部製品を直接読み込んでいないか確認する                     |
| `pnpm run sbom`                           | ライセンスを検査し、SBOM（`sbom.cdx.json`）を作成する                                              |
| `pnpm --filter @knowledge/db db:generate` | スキーマからマイグレーションを生成する                                                             |
| `pnpm --filter @knowledge/db db:migrate`  | マイグレーションを DB に適用する                                                                   |

## CI で使うツールを更新する

[セットアップ](./.github/actions/setup/action.yml) は、[配布用の Dockerfile](./deploy/Dockerfile) にある版と SHA-256 で pnpm を照合する。更新するときは次の順で進める。

1. [pnpm のリリース](https://github.com/pnpm/pnpm/releases) で版を選び、変数 `v` に入れる。空の作業用フォルダーで `npm view "pnpm@$v" dist.tarball dist.integrity` を実行し、取得先が `https://registry.npmjs.org/pnpm/-/` 配下か確認する。
2. `npm pack --ignore-scripts "pnpm@$v"` で取得する。`openssl dgst -sha512 -binary "pnpm-$v.tgz" | openssl base64 -A` の結果を `dist.integrity` の `sha512-` に続く値と比べる。配布元に疑いがあれば、同じ場所の値と一致しても保留する。
3. 同じ場所で `npm init -y`、`npm install --ignore-scripts --save-exact "pnpm@$v"`、[`npm audit signatures`](https://docs.npmjs.com/cli/v11/commands/npm-audit/#audit-signatures) を実行する。署名と来歴を検証し、`package-lock.json` の pnpm の `integrity` も同じ値か確認する。
4. 一致したファイルの `sha256sum "pnpm-$v.tgz"` が出す 64 桁の値を `PNPM_SHA256` に入れる。`PNPM_VERSION` と [package.json](./package.json) の `packageManager` も同じ PR で変える。レビューで取得先と版を確認し、別の環境でも照合する。

ロックファイルの外から取るものは、更新前後で次の記録を比べる。[ワークフロー](./.github/workflows/) の完全なコミット SHA で Action のコードを特定し、そこから取得するツールの版も調べる。

| 対象                                      | 取得元・版と照合先                                                                                                                                                              |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Node.js、npm、ランナーのコマンド          | `.nvmrc` はメジャー版。ランナーのイメージと `actions/setup-node` のログで取得元（キャッシュ、`actions/node-versions`、Node.js 公式）と実際の版を確認する。                      |
| SBOM 用の pnpm                            | npm から `dlx` で取得する。[sbom.mjs](./scripts/sbom.mjs) の `SBOM_PNPM` を照合する。セットアップとは別の版。                                                                   |
| Gitleaks、zizmor                          | Gitleaks は GitHub Releases の取得記録と Action の `src/index.js` の版を比べる。zizmor は Action の `support/locks/zizmor-latest.txt` が指定する版とハッシュで pip が照合する。 |
| Bun、Claude Code                          | `oven-sh/setup-bun` の取得元と `claude.ai` のインストーラーを確認する。ログの版を Claude Code Action の `action.yml` と `src/entrypoints/run.ts` に照らす。                     |
| Buildx、BuildKit                          | ランナーの Buildx がなければ GitHub Releases から取得する。`docker/setup-buildx-action` のログで両方の版を確認する。                                                            |
| actionlint、Trivy、サービスのイメージ     | レジストリーのダイジェストを `ci.yml`、[release-scan.mjs](./scripts/release-scan.mjs)、Compose、Dockerfile の固定値と比べる。                                                   |
| Playwright のブラウザーと OS のパッケージ | `pnpm-lock.yaml` に対応するブラウザーの版と配布先、apt の取得元と版をログで確認する。キャッシュを戻した場合は保存元の実行も追う。                                               |
| pg_bigm、draw.io                          | GitHub のタグと [pg_bigm.sha256](./docker/postgres/pg_bigm.sha256)、[drawio.json](./apps/web/drawio.json) のハッシュで照合する。                                                |

## 依存元で事故が起きたとき

1. **該当する更新と公開を止める。** 公式公報の製品・版・配布経路と対象期間（UTC）を記録する。該当するか判断できないものも含め、更新 PR のマージとタグ付けを保留する。進行中の該当ジョブは取り消す。対象外と確認できたセキュリティ修正は続ける。
2. **記録を保全する。** Actions の実行 ID・試行回数・コミット SHA ごとにログと成果物を非公開で保存する。ログの保存期間はリポジトリの Actions 設定で確認する。[Release](./.github/workflows/release.yml) の `images` は 1 日、`release` と `scan` は 7 日、[CI](./.github/workflows/ci.yml) の `main` の SBOM は 90 日の指定。各実行の期限を先に確認する。
3. **配布した版までたどる。** 取得時刻・取得先・版を当時の固定値、`pnpm-lock.yaml`、`sbom.cdx.json`、イメージ別の SBOM と突き合わせる。配布物、`sbom.cdx.json`、`image-scan-<版>.tar.gz` はそれぞれ[来歴の確認手順](./deploy/README.md#配布物を入手する)で署名元を検証する。`gh attestation verify` に `--source-digest` でその実行のコミット SHA も指定する。配布物の `compose.yaml` が指すダイジェストを GHCR と照合する。不一致なら公開を止める。署名だけではビルド中の侵害を否定できない。ログが欠けた期間や SBOM に載らないツールなど、判断できない範囲を記録する。
4. **認証情報と利用者を守る。** 該当ジョブの権限と、読めた秘密の値の名前を調べる。短期トークンの失効と操作履歴を確認し、漏れたおそれのある鍵は失効・交換する。生のログや調査中の脆弱性は [SECURITY.md](./SECURITY.md) に従い非公開で扱う。配布済みの版に影響のおそれがあれば、対象の版とダイジェスト、利用停止や[確認済みの版に戻す手順](./deploy/README.md#以前のバージョンに戻す)を利用者に知らせる。
5. **安全を確認できた分から再開する。** 公報と照合し、信頼できる取得元と版に戻すか、修正版に固定する。必要な鍵の交換後、疑わしいキャッシュや成果物を使わず CI と公開前の検査をやり直す。照合が通った対象と根拠、判断者、時刻を記録する。公開済みの版は上書きせず、新しい版を出す。

訓練は架空の公報と手元の模擬記録だけで行う。たとえば 4 月 1 日に `packages.example` から取得したツール 2.1 が対象なら、同日の 2.0 は継続、2.1 は停止、取得記録がない 2.1 は保留。確認済みの 2.2 で検査と鍵の交換を終えた想定で再開を記録する。実際の公開・鍵の失効・本番データの変更は行わない。

## 新しい版を出す

`main` のコミットに `v1.2.0` 形式のタグを付けて push すると、リリース処理が始まります。`main` の CI が成功していないコミットはリリースできません。

バージョン番号は、利用者が更新時に設定の変更などを行う必要がある場合はメジャー、機能を追加した場合はマイナー、修正だけの場合はパッチを上げます。

タグを付ける前に、GitHub Actions で `main` を選んで「Release」を手動で実行すると、候補を `trial-<実行 ID>-<試行回数>` の名前で GHCR に登録し、正式なバージョンのタグ付けと公開を除く処理を試せます。公開するときは次の例の `v1.2.0` をリリースするバージョンに置き換えてください。

```bash
git fetch origin main
git tag v1.2.0 origin/main
git push origin v1.2.0
```

[release.yml](./.github/workflows/release.yml) は`candidate` ジョブでリリース候補のイメージを GitHub のレジストリー（GHCR）に `1.2.0-candidate` のような名前で登録します。GHCR に書き込めるのは `candidate` と `publish` だけです。次に、配布物だけで起動してログインできることと、修正版が提供されている重大な脆弱性がイメージに含まれていないことを確認します。両方の検査に合格し、登録した候補と配布物のダイジェストが一致した場合だけ、同じイメージに正式なバージョンのタグを付け、SBOM、検査結果、来歴を証明する署名とともに GitHub Releases で公開します。

検査に失敗した場合は、実行結果の概要に表示された問題を修正してください。OS パッケージの脆弱性は、Debian が修正版を公開したあとにイメージを再ビルドすると解消できます。

公開処理（`publish`）の途中で失敗した場合は **「Re-run failed jobs」で再開してください。** 「Re-run all jobs」を選ぶとイメージが再ビルドされ、すでにタグを付けたイメージと内容が一致せず、公開が拒否されます。

リポジトリのコードを使って本番構成で動かすには、`docker buildx bake -f deploy/docker-bake.hcl --load` でイメージをビルドします。その後、`deploy/` に移動して[本番環境の起動手順](./deploy/README.md#初めて起動する)に従います。

## Claude の認証情報を専用環境に移す

`pull_request` では PR で変更された YAML が動き、環境の参照元は通常 `refs/pull/番号/merge` になる。この参照元を許すと、環境名を指定した別の PR 処理も候補になる。毎回オーナーが処理を確認して承認する方法もあるが、更新ごとの自動レビューを続けるため、認証情報を使う処理は保護された main から `workflow_run` で起動する。

1. 先に [main 側の処理](./.github/workflows/claude-review-main.yml) を取り込む。Actions → Policies ではこのファイルをオーナーの `workflow_run` に限る。Environments に `claude-review` を作り、Selected branches and tags で Branch の `main` だけを許す。タグや PR の参照元、release 環境は使わない。
2. オーナーが安全な端末で [`claude setup-token`](https://code.claude.com/docs/en/authentication#generate-a-long-lived-token) を実行し、ブラウザで許可する。トークンは端末に表示される。値や認証画面をチャットや Issue に貼ったり、旧トークンを Actions で取り出したりしない。
3. GitHub の **Settings → Environments → claude-review** を開く。**Environment secrets → Add environment secret** で Name に `CLAUDE_CODE_OAUTH_TOKEN`、Value に発行したトークンを入れ、**Add secret** で保存する。更新時は同じ環境の既存の項目を編集する。
4. オーナーが同じリポジトリで新しい差分のドラフト PR を出す。[Actions → Claude review (main)](https://github.com/ylabo0717/knowledge/actions/workflows/claude-review-main.yml) で PR 番号と最新の SHA が一致する実行を開く。`read` 内の `anthropics/claude-code-action` の成功、`publish` による PR への投稿、対象 SHA の `review` の成功を確認する。前回と同じ差分で結果が投稿済みなら、Claude の呼び出しを省くので、新しいトークンを検証できない。
5. [同名の秘密情報は環境の値が優先される](https://docs.github.com/en/actions/reference/security/secrets)。環境に値がなくても、リポジトリに旧値があればレビューは動く。環境への登録とレビューの成功を確かめたら、**Settings → Secrets and variables → Actions** を開く。**Environment secrets** の `claude-review` を残し、**Repository secrets** から旧 `CLAUDE_CODE_OAUTH_TOKEN` だけを削除する。
6. GitHub から削除しても、発行元のトークンは失効しない。[Claude の設定](https://support.claude.com/en/articles/10310342-how-do-i-log-out-of-all-active-sessions) で **Account → Where you’re logged in** を開き、旧トークンだけを **Log out** する。一覧に出ていなければ **Settings → Claude Code** を確認する。どれが旧トークンか判別できないときは推測で消さない。全セッションからのログアウトは新しいトークンにも影響する。
7. 保存先が専用環境だけになった後、別の差分で手順4を繰り返す。認証に失敗したら PR はドラフトのままにし、専用環境の登録先と名前を見直す。更新が必要なときも、リポジトリに戻さず専用環境で更新する。

環境はワークフロー名までは制限しない。main に入れる前に、専用環境を使うのが読み取りジョブだけであることを確認する。PR は読むだけで、収集と投稿は main の同じ版を使う。依頼元の成果物やキャッシュは使わない。

異常時は main 側のワークフローを無効にし、進行中の実行を中止する。両方の保存先を確認して発行元で失効させ、漏れたおそれのある値は再使用しない。未審査の PR はドラフトのままにして必須の検査を維持する。再開時は保護と保存先を確認し、専用環境に再発行した値を登録してから、オーナーが PR を開き直す。

## レビューとリリースの実行者を制限する

個人リポジトリではオーナーがレビューの起動とリリースを担当する。別の人がジョブを再実行しても最初の実行者の権限で動くため、ワークフローでは両方を確認する。`pull_request` では依頼側の YAML に PR の変更が反映される。オーナーは起動前にワークフローの変更を確認する。

通常の CI はレビューとは別に起動する。CI が Claude レビューを省くのは、[Dependabot の依存更新と確認できた場合](./scripts/dependabot-update.mjs)だけ。オーナーが CI を再実行した場合も、レビューが必要になる。

最新のコミットに `review` が付かないときは、Actions で依頼が成功したか、続く `Claude review (main)` の `start` が動いたかを調べる。実行者、対象の PR と SHA、ポリシーを確認し、原因を直してからオーナーがドラフトのまま PR を開き直す。ready への切り替えではレビューは始まらない。`review` が成功し、未解決の指摘がなくなってから ready for review にする。

公開前に **Settings** で次の設定を確認する。ワークフローに環境の名前を書くだけでは、どのタグから利用できるかを制限できない。

| 設定                   | 確認する内容                                                                                                                                                                                                                                                               |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Actions → General      | 既定のトークン権限は読み取り専用。外部の Action は完全なコミット SHA への固定を必須にする。コンテナのダイジェストとローカルの呼び出しは CI でも確認する。                                                                                                                  |
| Actions → Policies     | オーナーだけを許し、`.github/workflows/` の `release.yml` は `push` と `workflow_dispatch`、`claude-review.yml` は `pull_request`、`claude-review-main.yml` は `workflow_run` に限る。3ファイルを個別に指定し、公開リポジトリでの `pull_request_target` の禁止は維持する。 |
| Rulesets               | `main` は PR と未解決の指摘ゼロ、`check` の成功を必須とする。`v*` の作成は独立したタグのルールで制限し、オーナーだけを例外にする。既存の `release tags` の更新・削除禁止には例外を付けない。                                                                               |
| Environments → release | Selected branches and tags を選び、Tag にだけ `v[0-9]*.[0-9]*.[0-9]*` を指定する。ブランチは許可しない。環境のパターンは数字以外にも一致するので、ワークフローでも版の形式を絞る。手動試行は `main` に限り、この環境を使わない。                                           |

変更前に対象・実行者・例外を記録する。ポリシーは Evaluate で始め、Policy insights と Actions の実行履歴で通常の PR、Dependabot、オーナーのレビューとリリースの条件を照合してから Active にする。設定の確認だけのためにタグを作ったり候補を登録したりしない。

意図した処理まで止まったら公開を中断し、変更したポリシーだけを Evaluate に戻す。タグの作成制限だけを戻す場合は追加したルールだけを無効にする。環境の条件や SHA の要件は記録した状態と比較し、許可する対象を直してから再確認する。一人で運用する間は、承認者を本人だけにした状態で自己承認を禁止しない。

## 新しいワークフローと自動化の権限を管理する

新規・改名直後の初回から制限するため、[Actions → Policies](https://github.com/ylabo0717/knowledge/settings/actions/rules) で全ワークフローを対象にし、実行者をオーナーに限る。除外するのは下表の上から4ファイルの **完全なパス** だけ。この4件には別のポリシーでオーナーと `dependabot[bot]` だけを許す。表のファイルはすべて `.github/workflows/` 直下。呼び出し先も含め、起動条件を YAML で下表に絞る。

| ファイル                 | 起動の契機                         | 書き込み先と認証情報                                                                 |
| ------------------------ | ---------------------------------- | ------------------------------------------------------------------------------------ |
| `ci.yml`                 | main 向け PR、main への push       | テストは読み取りのみ。キャッシュの保存は main への push だけ                         |
| `gitleaks.yml`           | PR、CI からの呼び出し              | 読み取りのみ                                                                         |
| `oracle.yml`             | CI からの呼び出し、週次、手動      | 読み取りのみ。週次・手動はオーナーが担当                                             |
| `lock-pull-request.yml`  | PR を開く・開き直す                | 当該 PR のロック。コードは取得しない                                                 |
| `dependency-check.yml`   | main の週次・手動                  | 検査は読み取りのみ。失敗時の通知だけが Issue を作成                                  |
| `claude-review.yml`      | main 向け PR                       | 依頼のみ。コードの取得、認証情報の利用、書き込みはしない                             |
| `claude-review-main.yml` | レビュー依頼の完了                 | 読み取りだけが専用環境を使う。投稿は PR と Issue、開始と終了はチェックに書き込む     |
| `release.yml`            | 版タグの push、main からの手動試行 | 候補はパッケージに書き込む。正式公開だけが release 環境、リリース、証明、OIDC を使う |

上の2つの実行者ポリシーは対象を重ねない。Release と Claude review の個別の制限は既定の制限と併用する。新しい例外は用途・イベント・実行者・書き込み先を確認し、`scripts/ci-matrix.test.ts` の検査を更新する。改名先を許可する前に古いパスを例外から外す。例外を広いパターンで指定しない。

1. 両方を Evaluate にし、[Policy insights](https://github.com/ylabo0717/knowledge/settings/actions/rules/insights) と履歴で通常の PR、Dependabot、再利用、定期実行の実行者を照合する。週次の担当が変わった場合はオーナーがスケジュールを更新する。履歴がなければ模擬確認として記録し、初回実行も確認する。
2. 例外の4件、既定の順に Active にする。新規・改名先はオーナー以外が起動できず、例外でも別の bot が起動できないことを確認する。問題があれば変更したポリシーだけを Evaluate に戻す。既存の保護は外さない。
3. 連携の追加・更新・廃止時に、Settings の GitHub Apps、Deploy keys と、個人の Developer settings の PAT を照合する。用途、対象、必要な権限、期限、失効方法を非公開で記録する。不明なものは所有者に確認し、不要なら対象から外すか失効させる。公開の確認記録には範囲と未確認事項だけを残す。

オーナー本人として動く連携は実行者の制限では区別できない。対象をこのリポジトリだけに絞れる GitHub App を優先し、通常のコード更新には Workflows の書き込みを許さない。PAT は期限と対象を絞り、Deploy key は読み取り専用を原則とする。他の利用者の PAT など一覧できない権限は、リポジトリへの書き込み権限の見直しと、ワークフロー変更・実行履歴の確認で補う。
