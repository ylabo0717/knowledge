# 開発の手引き / Contributing

**プルリクエストは、いまは受け付けていません。** 不具合の報告は issue で受け付けますが、返信や修正は約束できません。脆弱性は issue に書かず、[SECURITY.md](./SECURITY.md) の方法で知らせてください。

Apache License 2.0 の範囲で、フォークして自由に変更できます。下は、手元で開発するときと、新しい版を出すときの手順です。構成と開発の決まりは [CLAUDE.md](./CLAUDE.md) にあります。設計の理由は、それぞれのコードのコメントに書いています。

**This project does not accept pull requests at the moment.** You can report bugs as issues, but replies and fixes are not guaranteed. Report vulnerabilities as described in [SECURITY.md](./SECURITY.md), not in an issue. You are free to fork and modify the code under the Apache License 2.0.

## 開発を始める

変更をすぐ反映しながら開発するときは、アプリ本体をホストの `pnpm dev` で動かし、Docker ではミドルウェアだけを起動する（アプリのコンテナと同じポートを使うので、両方は同時に動かさない）。

必要なもの: Node.js 26（`.nvmrc`）、pnpm 10、Docker、[jq](https://jqlang.org/download/)（CI のレビュー判定のテストに使う）、[gitleaks](https://github.com/gitleaks/gitleaks#installing)（コミット前の秘密情報の検査に使う）

```bash
pnpm install
cp .env.example .env
docker compose up -d postgres versitygw create-bucket mailpit gotenberg
pnpm --filter @knowledge/db db:migrate
pnpm dev
```

- 画面: http://localhost:3000
- API: http://localhost:8787/api/v1
- 届いたメール（ログインのコード・通知）: http://localhost:8025
- データは、Compose のプロジェクト `knowledge-dev` のボリュームに入る。リポジトリを 2 つ以上のフォルダーに取り出しても同じデータを使うので、分けるときは `COMPOSE_PROJECT_NAME` に別の名前を付ける（ポートは同じなので、同時には動かせない）

SSO を手元で試すには、偽物の ID プロバイダーを別の端末で起動し、管理画面の「全体設定」の「SSO」に次の値を入れる（`.env` の `OIDC_*` に書いて `pnpm dev` し直してもよい）。ログインの画面の「SSO でログイン」から、並んだ人を押すとその人として入れる。

```bash
apps/worker/node_modules/.bin/tsx .claude/skills/verify-knowledge/scripts/fake-idp.mts 18090 http://localhost:3000
# OIDC_ISSUER=http://127.0.0.1:18090 / OIDC_CLIENT_ID=knowledge / OIDC_CLIENT_SECRET=fake-idp-secret / OIDC_TRUST_EMAIL=true
```

`pnpm install` で Git フック（[lefthook.yml](./lefthook.yml)）も入る。コミットの前に変えたファイルの Biome と gitleaks、push の前に `pnpm check` が走る。Claude Code からの push では、先に、[CLAUDE.md](./CLAUDE.md) が求める見直し（形式検証や `/code-review` など）の記録があるかも確かめる。

## テストの準備

配布とバックアップのテストは本番の Linux と同じ GNU tar と GNU date を使う。macOS で Homebrew を使う場合は、次のようにテスト用のシェルで切り替える。

```bash
brew install gnu-tar coreutils
export PATH="$(brew --prefix gnu-tar)/libexec/gnubin:$(brew --prefix coreutils)/libexec/gnubin:$PATH"
```

## よく使うコマンド

| コマンド                                  | 内容                                                                   |
| ----------------------------------------- | ---------------------------------------------------------------------- |
| `pnpm check`                              | lint・型検査・テスト・依存の向き・使われないコードの検査をまとめて実行 |
| `pnpm test`                               | テスト                                                                 |
| `pnpm --filter @knowledge/e2e e2e`        | 主要な流れの E2E テスト（始め方は CLAUDE.md の「コマンド」）           |
| `pnpm unused`                             | どこからも使われないファイル・export・依存の検査                       |
| `pnpm depcheck`                           | 依存の向きの検査（中核が外部の製品を読み込んでいないか）               |
| `pnpm run sbom`                           | ライセンスの検査と SBOM（`sbom.cdx.json`）の作成                       |
| `pnpm --filter @knowledge/db db:generate` | スキーマからマイグレーションを生成                                     |
| `pnpm --filter @knowledge/db db:migrate`  | マイグレーションを DB に当てる                                         |

## 新しい版を出す

新しい版は、`main` のコミットに `v1.2.0` の形のタグを付けて push すると出る。

```bash
git fetch origin main
git tag v1.2.0 origin/main
git push origin v1.2.0
```

[release.yml](./.github/workflows/release.yml) は、`main` に取り込まれ、CI が成功したコミットだけを受け付ける。ビルドしたイメージを `candidate` が GitHub のレジストリー（GHCR）に `1.2.0-candidate` のような名前で登録する。GHCR に書き込めるのは `candidate` と `publish` だけ。

`smoke` が配布物だけで起動してログインできることを確かめる。`scan` がイメージに直した版のある重大な脆弱性がないことを調べる。どちらも通り、登録した候補と配布物のダイジェストが一致したら、`publish` が同じイメージに正式な版を付け、配布物を SBOM・検査の結果・来歴の署名と一緒に Releases に載せる。

タグを付ける前に、GitHub の Actions の画面で「Release」を `main` で手で走らせると、GHCR に `trial-<実行 ID>-<試行回数>` の名前で候補を登録して検査まで試せる。正式な版と GitHub Releases は作らない。

検査で落ちたら、実行の画面のまとめに出るものを直す。OS のパッケージなら、直した版が Debian から出たあとに作り直せば直る。公開の途中（`publish`）で落ちたら「Re-run failed jobs」で続ける。「Re-run all jobs」はイメージを作り直すので、先に付いた版と中身が食い違い、断られる。

版は、使う人が上げるときに設定の変更などの作業が要るならメジャー、機能が増えたならマイナー、直しだけならパッチを上げる。

リポジトリのコードのまま本番の構成を動かすには、`docker buildx bake -f deploy/docker-bake.hcl --load` でイメージを作ってから、`deploy/` で同じ手順を行う。

## レビューとリリースの実行者を制限する

個人リポジトリではオーナーがレビューの起動とリリースを担当する。別の人がジョブを再実行しても最初の実行者の権限で動くため、ワークフローでは両方を確認する。レビューの規約とスクリプトは `main` の版を使うが、`pull_request` では実行する YAML 自体に変更が反映される。オーナーはレビューを起動する前にワークフローの変更を確認する。

通常の CI はレビューとは別に起動する。CI が Claude レビューを省くのは、[Dependabot の依存更新と確認できた場合](./scripts/dependabot-update.mjs)だけ。オーナーが CI を再実行した場合も、レビューが必要になる。

レビューが起動しなかったときは、オーナーが変更を確認し、同じリポジトリでドラフトの PR を開き直す。最新のコミットでレビューに通り、未解決の指摘がなくなってから ready for review にする。

公開前に **Settings** で次の設定を確認する。ワークフローに環境の名前を書くだけでは、どのタグから利用できるかを制限できない。

| 設定                   | 確認する内容                                                                                                                                                                                                                                                                                                 |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Actions → General      | 既定のトークン権限は読み取り専用。外部の Action は完全なコミット SHA への固定を必須にする。コンテナのダイジェストとローカルの呼び出しは CI でも確認する。                                                                                                                                                    |
| Actions → Policies     | `.github/workflows/release.yml` はオーナーの `push` と `workflow_dispatch`、`.github/workflows/claude-review.yml` はオーナーの `pull_request` だけを許す。2つのファイルを別々に指定し、通常の CI や Dependabot の検査を巻き込まない。公開リポジトリでの `pull_request_target` の既定の禁止に例外を作らない。 |
| Rulesets               | `main` は PR と未解決の指摘ゼロ、`check` の成功を必須とする。`v*` の作成は独立したタグのルールで制限し、オーナーだけを例外にする。既存の `release tags` の更新・削除禁止には例外を付けない。                                                                                                                 |
| Environments → release | Selected branches and tags を選び、Tag にだけ `v[0-9]*.[0-9]*.[0-9]*` を指定する。ブランチは許可しない。環境のパターンは数字以外にも一致するので、ワークフローでも版の形式を絞る。手動試行は `main` に限り、この環境を使わない。                                                                             |

変更前に対象・実行者・例外を記録する。ポリシーは Evaluate で始め、Policy insights と Actions の実行履歴で通常の PR、Dependabot、オーナーのレビューとリリースの条件を照合してから Active にする。設定の確認だけのためにタグを作ったり候補を登録したりしない。

意図した処理まで止まったら公開を中断し、変更したポリシーだけを Evaluate に戻す。タグの作成制限だけを戻す場合は追加したルールだけを無効にする。環境の条件や SHA の要件は記録した状態と比較し、許可する対象を直してから再確認する。一人で運用する間は、承認者を本人だけにした状態で自己承認を禁止しない。
