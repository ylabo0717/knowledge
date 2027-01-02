# 開発の手引き / Contributing

**現在、プルリクエストは受け付けていません。** 不具合は Issue で報告できますが、返信や修正はお約束できません。脆弱性は Issue に書かず、[非公開で報告](./SECURITY.md)してください。

Apache License 2.0 の範囲で自由にフォーク・変更できます。構成と開発ルールは [CLAUDE.md](./CLAUDE.md)、設計の理由はコードのコメントを参照してください。

**This project does not accept pull requests at the moment.** You can report bugs as issues, but replies and fixes are not guaranteed. Report vulnerabilities as described in [SECURITY.md](./SECURITY.md), not in an issue. You are free to fork and modify the code under the Apache License 2.0.

## 開発環境を起動する

ミドルウェアは Docker、アプリはホストの `pnpm dev` で起動します。ポートが重複するため、アプリのコンテナは同時に起動しないでください。

必要なものは Node.js 26（`.nvmrc`）、pnpm 10、Docker、[jq](https://jqlang.org/download/)（レビュー判定のテスト用）、[gitleaks](https://github.com/gitleaks/gitleaks#installing)（コミット前の秘密情報検査用）です。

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
- 既定では別のクローンも `knowledge-dev` のボリュームを共有します。データを分けるにはクローンごとに `COMPOSE_PROJECT_NAME` を変えます。ポートは共通なので同時起動はできません。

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

「SSO でログイン」を押し、ユーザーを選んでログインします。

`pnpm install` で [Git フック](./lefthook.yml)も入ります。コミット前に Biome と gitleaks、push 前に `pnpm check` が動きます。Claude Code や Codex からの push では [CLAUDE.md](./CLAUDE.md) が求める形式検証や `/code-review` などの記録も確認します。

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

[CI のセットアップ](./.github/actions/setup/action.yml)では [Dockerfile](./deploy/Dockerfile) のバージョン番号と SHA-256 ハッシュで pnpm を検証します。

1. [pnpm のリリース一覧](https://github.com/pnpm/pnpm/releases)で更新先のバージョンを選び、バージョン番号を変数 `v` に設定します。空の作業用フォルダーで `npm view "pnpm@$v" dist.tarball dist.integrity` を実行し、ダウンロード URL が `https://registry.npmjs.org/pnpm/-/` で始まることを確認します。
2. `npm pack --ignore-scripts "pnpm@$v"` でパッケージをダウンロードします。`openssl dgst -sha512 -binary "pnpm-$v.tgz" | openssl base64 -A` の結果が `dist.integrity` の `sha512-` に続く値と一致するか確認します。配布元に疑いがあれば、同じ配布元が示す値と一致しても更新を保留してください。
3. 同じフォルダーで `npm init -y`、`npm install --ignore-scripts --save-exact "pnpm@$v"`、[`npm audit signatures`](https://docs.npmjs.com/cli/v11/commands/npm-audit/#audit-signatures) を順に実行し、署名とパッケージの来歴を検証します。`package-lock.json` に記録された pnpm の `integrity` が手順 1 の値と一致することも確認します。
4. 検証したファイルに対して `sha256sum "pnpm-$v.tgz"` を実行し、出力された 64 桁の値を `PNPM_SHA256` に設定します。同じ PR で `PNPM_VERSION` と [package.json](./package.json) の `packageManager` も更新します。レビューでは取得元とバージョンを確認し、別の環境でも照合します。

ロックファイルで管理していないツールやイメージは、次の表を参考に更新前後の記録を比較します。[ワークフロー](./.github/workflows/) に記載された完全なコミット SHA から各 Action のコードを特定し、その Action が取得するツールのバージョンも確認します。

| 対象                                    | 取得元とバージョンの確認方法                                                                                                                                                                                          |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Node.js、npm、ランナー上のコマンド      | `.nvmrc` で指定するのはメジャーバージョンだけです。ランナーのイメージと `actions/setup-node` のログで、取得元（キャッシュ、`actions/node-versions`、Node.js 公式サイト）と実際のバージョンを確認します。              |
| SBOM 作成用の pnpm                      | セットアップで使う pnpm とはバージョンが異なります。`dlx` で npm から取得したバージョンを [sbom.mjs](./scripts/sbom.mjs) の `SBOM_PNPM` と照合します。                                                                |
| Gitleaks、zizmor                        | Gitleaks は GitHub Releases からダウンロードしたバージョンを Action の `src/index.js` と照合します。zizmor は Action の `support/locks/zizmor-latest.txt` に記載されたバージョンとハッシュを使って pip が検証します。 |
| Bun、Claude Code                        | `oven-sh/setup-bun` が Bun を取得する場所と、`claude.ai` のインストーラーを確認します。ログに記録されたバージョンを Claude Code Action の `action.yml` と `src/entrypoints/run.ts` に照らして確認します。             |
| Buildx、BuildKit                        | ランナーに Buildx がなければ GitHub Releases から取得します。`docker/setup-buildx-action` のログで両方のバージョンを確認します。                                                                                      |
| actionlint、Trivy、サービスのイメージ   | レジストリーのダイジェストを `ci.yml`、[release-scan.mjs](./scripts/release-scan.mjs)、Compose、Dockerfile に指定した値と比較します。                                                                                 |
| Playwright のブラウザーと OS パッケージ | ログで `pnpm-lock.yaml` に対応するブラウザーのバージョンと配布元、apt で取得したパッケージの取得元とバージョンを確認します。キャッシュを復元した場合は、それを保存したワークフローの実行履歴も確認します。            |
| pg_bigm、draw.io                        | GitHub のタグと [pg_bigm.sha256](./docker/postgres/pg_bigm.sha256)、[drawio.json](./apps/web/drawio.json) のハッシュで照合する。                                                                                      |

## 依存先でセキュリティ上の問題が発覚したとき

1. **影響を受ける更新とリリースを止めます。** 配布元の公式発表から対象の製品、バージョン、配布経路、期間（UTC）を記録します。影響の有無を判断できないものも含め、更新 PR のマージとタグ付けを保留し、進行中の該当ジョブを取り消します。影響を受けないと確認できたセキュリティ修正は続けます。
2. **調査に必要な記録を保存します。** GitHub Actions の実行 ID、試行回数、コミット SHA ごとにログと成果物を非公開で保存します。ログの保存期間はリポジトリの Actions 設定で確認できます。[Release](./.github/workflows/release.yml) の成果物の保存期間は `images` が 1 日、`release` と `scan` が 7 日です。`main` の [CI](./.github/workflows/ci.yml) で作成した SBOM は 90 日です。実行ごとの保存期限を先に確認してください。
3. **配布済みのバージョンへの影響を調べます。** 取得時刻、取得元、バージョンを当時の設定値、`pnpm-lock.yaml`、`sbom.cdx.json`、イメージごとの SBOM と照合します。配布物、`sbom.cdx.json`、`image-scan-<version>.tar.gz` の署名元は[配布物の検証手順](./deploy/README.md#配布物を入手する)に従ってそれぞれ確認します。`gh attestation verify` の `--source-digest` にはその実行のコミット SHA も指定してください。配布物の `compose.yaml` に記載されたダイジェストが GHCR と一致しない場合は公開を止めます。署名だけではビルド中の侵害を否定できません。ログが残っていない期間や SBOM に記載のないツールなど、影響を判断できない範囲を記録します。
4. **認証情報と利用者を守ります。** 該当ジョブの権限と、ジョブが読み取れたシークレットの名前を調べます。短期トークンの失効と操作履歴を確認し、漏えいのおそれがある鍵を失効させて交換します。ログの原本や調査中の脆弱性は [SECURITY.md](./SECURITY.md) に従い非公開で扱います。配布済みのバージョンに影響するおそれがあれば、対象のバージョンとダイジェスト、利用停止や[安全を確認したバージョンに戻す手順](./deploy/README.md#以前のバージョンに戻す)を利用者に知らせます。
5. **安全を確認できたものから更新とリリースを再開します。** 公式発表と照合し、信頼できる取得元とバージョンに戻すか、問題を修正したバージョンに固定します。必要な鍵を交換したあと、疑わしいキャッシュや成果物を使わずに CI と公開前の検査をやり直します。照合できた対象と根拠、判断した人、時刻を記録します。公開済みのバージョンは上書きせず、新しいバージョンをリリースします。

訓練では架空の発表と手元の模擬記録だけを使います。たとえば、4 月 1 日に `packages.example` から取得したツールのバージョン 2.1 が対象なら、同日の 2.0 は利用を続け、2.1 は停止します。2.1 でも取得記録がない場合は判断を保留します。安全を確認した 2.2 で検査と鍵の交換を終えたと想定し、再開を記録します。実際の公開、鍵の失効、本番データの変更は行いません。

## 新しいバージョンをリリースする

リリースできるのは `main` で CI に合格したコミットだけです。利用者に設定変更などが必要ならメジャー、機能追加ならマイナー、修正だけならパッチを上げます。

**リリースノート**　[RELEASE_NOTES.md](./RELEASE_NOTES.md) を次のバージョンの内容に書き換え、プルリクエストで `main` に入れます。1 行目は `# v1.2.0` の形にし、この番号がそのままタグになります。その下に主な変更と更新時の注意を書きます。前のバージョンの文は GitHub Releases に残るため、消してかまいません。公開時に、プルリクエストの一覧の前に自動で載ります。

**予行演習**　GitHub Actions で `main` の「Release」を手動実行します。GHCR に `trial-<run-id>-<run-attempt>`（実行 ID と試行回数）が登録され、正式なタグ付けと公開は省略されます。`RELEASE_NOTES.md` がリリース済みのバージョンのままなら、ビルドの前に失敗します。

**公開**　`RELEASE_NOTES.md` の 1 行目のバージョンをタグにして push します。

```bash
git fetch origin main
version="$(git show origin/main:RELEASE_NOTES.md | sed -n '1s/^# //p')"
git tag "$version" origin/main && git push origin "$version"
```

[Release](./.github/workflows/release.yml) の `candidate` が GHCR に候補（例：`1.2.0-candidate`）を登録します。GHCR に書き込めるのは `candidate` と `publish` だけです。

次の条件をすべて満たすと、同じイメージに正式なタグを付け、SBOM・検査結果・来歴を証明する署名とともに GitHub Releases で公開します。

- 配布物だけで起動・ログインできる。
- knowledge のイメージに、中の部品に修正版がある重大な脆弱性が残っていない。
- 候補と配布物のダイジェストが一致する。

検査に失敗した場合は実行結果の概要に表示された問題を修正してください。OS パッケージの脆弱性は、Debian が修正済みのパッケージを公開したあとにイメージを再ビルドすると解消できます。

公開処理（`publish`）の途中で失敗した場合は **「Re-run failed jobs」で再開してください。** 「Re-run all jobs」を選ぶとイメージが再ビルドされ、すでにタグを付けたイメージと内容が一致せず、公開が拒否されます。

リポジトリのコードを使って本番構成で動かすには、`docker buildx bake -f deploy/docker-bake.hcl --load` でイメージをビルドします。その後、`deploy/` に移動して[本番環境の起動手順](./deploy/README.md#初めて起動する)に従います。

## Claude の認証情報を専用環境に移す

`pull_request` は PR で変更された YAML を実行する。通常の参照元 `refs/pull/番号/merge` を許可すると、別の PR 処理も環境を指定できる。更新ごとに手動承認せず安全にレビューするため、認証情報を使う処理は保護された `main` から `workflow_run` で起動する。

1. 先に [main 側の処理](./.github/workflows/claude-review-main.yml) を取り込む。Actions → Policies ではこのファイルをオーナーの `workflow_run` に限る。Environments に `claude-review` を作り、Selected branches and tags で Branch の `main` だけを許す。タグや PR の参照元、release 環境は使わない。
2. オーナーが安全な端末で [`claude setup-token`](https://code.claude.com/docs/en/authentication#generate-a-long-lived-token) を実行し、ブラウザで許可する。トークンは端末に表示される。値や認証画面をチャットや Issue に貼ったり、旧トークンを Actions で取り出したりしない。
3. GitHub の **Settings → Environments → claude-review** を開く。**Environment secrets → Add environment secret** で Name に `CLAUDE_CODE_OAUTH_TOKEN`、Value に発行したトークンを入れ、**Add secret** で保存する。更新時は同じ環境の既存の項目を編集する。
4. オーナーが同じリポジトリで新しい差分のドラフト PR を出す。[Actions → Claude review (main)](https://github.com/ylabo0717/knowledge/actions/workflows/claude-review-main.yml) で PR 番号と最新の SHA が一致する実行を開く。`read` 内の `anthropics/claude-code-action` の成功、`publish` による PR への投稿、対象 SHA の `review` の成功を確認する。前回と同じ差分で結果が投稿済みなら、Claude の呼び出しを省くので、新しいトークンを検証できない。
5. [同名の秘密情報は環境の値が優先される](https://docs.github.com/en/actions/reference/security/secrets)。環境に値がなくても、リポジトリに旧値があればレビューは動く。環境への登録とレビューの成功を確かめたら、**Settings → Secrets and variables → Actions** を開く。**Environment secrets** の `claude-review` を残し、**Repository secrets** から旧 `CLAUDE_CODE_OAUTH_TOKEN` だけを削除する。
6. GitHub から削除しても、発行元のトークンは失効しない。[Claude の設定](https://support.claude.com/en/articles/10310342-how-do-i-log-out-of-all-active-sessions) で **Account → Where you’re logged in** を開き、旧トークンだけを **Log out** する。一覧に出ていなければ **Settings → Claude Code** を確認する。どれが旧トークンか判別できないときは推測で消さない。全セッションからのログアウトは新しいトークンにも影響する。
7. 保存先が専用環境だけになった後、別の差分で手順4を繰り返す。認証に失敗したら PR はドラフトのままにし、専用環境の登録先と名前を見直す。更新が必要なときも、リポジトリに戻さず専用環境で更新する。

環境の設定だけでは、利用できるワークフローを名前で制限できない。`main` にマージする前に、専用環境を使うのが読み取りジョブだけであることを確認する。PR の内容は読み取り専用とし、情報の収集と結果の投稿には `main` の同じコミットを使う。レビューを依頼したワークフローの成果物やキャッシュは使わない。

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
| Environments → release | Selected branches and tags を選び、Tag にだけ `v[0-9]*.[0-9]*.[0-9]*` を指定する。ブランチは許可しない。このパターンは数字以外の文字にも一致するため、ワークフローでもバージョン番号の形式を検証する。手動実行は `main` に限り、この環境を使わない。                       |

変更前に対象・実行者・例外を記録する。ポリシーは Evaluate で始め、Policy insights と Actions の実行履歴で通常の PR、Dependabot、オーナーのレビューとリリースの条件を照合してから Active にする。設定の確認だけのためにタグを作ったり候補を登録したりしない。

意図した処理まで止まったら公開を中断し、変更したポリシーだけを Evaluate に戻す。タグの作成制限だけを戻す場合は追加したルールだけを無効にする。環境の条件や SHA の要件は記録した状態と比較し、許可する対象を直してから再確認する。一人で運用する間は、承認者を本人だけにした状態で自己承認を禁止しない。

## 新しいワークフローと自動化の権限を管理する

新規・改名直後の初回から制限するため、[Actions → Policies](https://github.com/ylabo0717/knowledge/settings/actions/rules) で全ワークフローを対象にし、実行者をオーナーに限る。除外するのは下表の上から4ファイルの **完全なパス** だけ。この4件には別のポリシーでオーナーと `dependabot[bot]` だけを許す。表のファイルはすべて `.github/workflows/` 直下。呼び出し先も含め、起動条件を YAML で下表に絞る。

| ファイル                 | 起動の契機                               | 書き込み先と認証情報                                                                                      |
| ------------------------ | ---------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `ci.yml`                 | main 向け PR、main への push             | テストは読み取りのみ。キャッシュの保存は main への push だけ                                              |
| `gitleaks.yml`           | PR、CI からの呼び出し                    | 読み取りのみ                                                                                              |
| `oracle.yml`             | CI からの呼び出し、週次、手動            | 読み取りのみ。週次・手動はオーナーが担当                                                                  |
| `lock-pull-request.yml`  | PR を開く・開き直す                      | 当該 PR のロック。コードは取得しない                                                                      |
| `dependency-check.yml`   | main の週次・手動                        | 検査は読み取りのみ。失敗時の通知だけが Issue を作成                                                       |
| `claude-review.yml`      | main 向け PR                             | 依頼のみ。コードの取得、認証情報の利用、書き込みはしない                                                  |
| `claude-review-main.yml` | レビュー依頼の完了                       | 読み取りだけが専用環境を使う。投稿は PR と Issue、開始と終了はチェックに書き込む                          |
| `release.yml`            | リリースタグの push、`main` での手動実行 | リリース候補はパッケージに書き込む。`release` 環境、リリース、成果物の証明、OIDC を使うのは正式公開時だけ |

上の2つの実行者ポリシーは対象を重ねない。Release と Claude review の個別の制限は既定の制限と併用する。新しい例外は用途・イベント・実行者・書き込み先を確認し、`scripts/ci-matrix.test.ts` の検査を更新する。改名先を許可する前に古いパスを例外から外す。例外を広いパターンで指定しない。

1. 両方を Evaluate にし、[Policy insights](https://github.com/ylabo0717/knowledge/settings/actions/rules/insights) と履歴で通常の PR、Dependabot、再利用、定期実行の実行者を照合する。週次の担当が変わった場合はオーナーがスケジュールを更新する。履歴がなければ模擬確認として記録し、初回実行も確認する。
2. 例外の4件、既定の順に Active にする。新規・改名先はオーナー以外が起動できず、例外でも別の bot が起動できないことを確認する。問題があれば変更したポリシーだけを Evaluate に戻す。既存の保護は外さない。
3. 連携の追加・更新・廃止時に、Settings の GitHub Apps、Deploy keys と、個人の Developer settings の PAT を照合する。用途、対象、必要な権限、期限、失効方法を非公開で記録する。不明なものは所有者に確認し、不要なら対象から外すか失効させる。公開の確認記録には範囲と未確認事項だけを残す。

オーナー本人として動く連携は実行者の制限では区別できない。対象をこのリポジトリだけに絞れる GitHub App を優先し、通常のコード更新には Workflows の書き込みを許さない。PAT は期限と対象を絞り、Deploy key は読み取り専用を原則とする。他の利用者の PAT など一覧できない権限は、リポジトリへの書き込み権限の見直しと、ワークフロー変更・実行履歴の確認で補う。
