# knowledge

ナレッジ共有サービス。決まりは、破ると落ちる形（構造 → 型 → lint → テスト）でコードに書く。この順に、できるだけ手前で守る。
「なぜそうしたか」は、それを守るコードのすぐ上のコメントに書く。設計の文書は別に作らない。文書に書くのは、コードで守れない決まりと手順だけ（このファイル、`.claude/skills/`、`deploy/README.md`）。

## コンセプト

- Web で書く Markdown ノート。書いたものは基本的に公開（非公開は例外で、管理者は閲覧可）
- ノートの持ち主は 1 人。持ち主が選んだ共同編集者も書けるが、書くのは同時に 1 人で、交代で書く。リアルタイム共同編集はしない
- API ファースト。画面・AI エージェント（MCP）・ほかのシステムはすべて同じ API を使う
- 人が書いたものと AI が書いたものを、版・ノート・フィードで区別する
- 文章を作る AI はサービスに組み込まない。要約や下書きは、利用者が自分の AI エージェントから API（MCP）で行う
- 反応（読まれた人数・いいね・コメント・リンク）は書いた本人に返す。人やノートのランキング、ポイント、よく読まれたノートの紹介は、利用者の画面に作らない（閲覧が偏り、書く人を比べることになる）。管理者の利用状況の統計は別
- サーバー 1 台で動く構成を前提にする。複数台に分けるための仕組みは足さない

## 構成

| パス                | 役割                                                                                                                                                                                                                           |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `apps/web`          | Next.js 16。表示専用の層。業務ロジックを持たず、API を呼ぶだけ                                                                                                                                                                 |
| `apps/api`          | 独立した Hono サーバー。oRPC で REST（`/api/v1`）と OpenAPI を提供し、MCP（`/mcp`）も載せる                                                                                                                                    |
| `apps/worker`       | pg-boss のジョブ処理（アウトボックスの配信、版の区切り、索引更新、集計、通知）                                                                                                                                                 |
| `apps/e2e`          | 主要な流れの E2E テスト（Playwright）。本番のビルドの画面・API・ジョブ処理をまとめて動かし、画面だけを操作する                                                                                                                 |
| `plugins/knowledge` | AI エージェントに MCP の接続と Skill を配るプラグイン。リポジトリがそのままマーケットプレイス（`.claude-plugin/marketplace.json`）になる。中身を変えたら `plugin.json` の `version` を上げる（上げないと、入れた人に届かない） |
| `packages/core`     | 中核のロジックと接続口（ポート）。外部の製品もほかのパッケージも読み込まない                                                                                                                                                   |
| `packages/contract` | API の契約（oRPC + zod）。画面・API・MCP・外部クライアントが共有する                                                                                                                                                           |
| `packages/db`       | Drizzle のスキーマとマイグレーション                                                                                                                                                                                           |
| `packages/adapters` | 接続口の実装（S3 互換ストレージなど）。各接続口に共通テストを用意する                                                                                                                                                          |
| `packages/markdown` | unified による Markdown → HTML の変換と無害化、リンク・タグ・見出しの抽出                                                                                                                                                      |
| `packages/manual`   | アプリの「使い方」（`/help`）の本文（Markdown）と画面の写真。API が起動時に DB へ入れる。写真は `apps/e2e/manual/` のスクリプトで撮る                                                                                          |
| `packages/logger`   | 画面（ブラウザー・サーバー）・API・ジョブ処理で共通のロガー（LogTape）。各プロセスの入口で `setupLogger()` を呼ぶ                                                                                                              |
| `packages/metrics`  | API・ジョブ処理で共通の OpenTelemetry の計測。各プロセスの入口で `setupMetrics()` を呼ぶ。送り先の環境変数がなければ何もしない                                                                                                 |

## 開発の原則

- **TDD**: 振る舞いを変える変更は、先に失敗するテストを書いてから実装する。バグ修正は再現するテストから始める。テストは実装の詳細ではなく、外から見える振る舞い（中核の関数、API の契約）を確かめる
- **テストは決定的に**: CI で走るテストの結果は、機械の速さ・混み具合・いまの時刻で変わってはならない。同じコードなら何度走らせても同じ結果になるようにする
  - かかった時間を測って比べない。速さは `*.bench.ts` のベンチマークで測り、CI では走らせない（`pnpm --filter <パッケージ> bench`）。計算の手間に上限があることは、時間ではなく上限を超える入力での結果で確かめる
  - 時刻は時計を、時間の上限はタイマーを注入し、テストが決めて進める（例: `packages/adapters/src/testing/manual-timers.ts`）
  - 別のスレッドや外の処理と時間で競わせない。終わらない処理は、テストが止めるまで返らない偽物で作る（例: `packages/adapters/src/testing/blocking-worker.ts`）
  - テストの時間の上限は止まったテストを見つけるためだけに使い、上限に近い重さのテストは書かない
  - `pnpm lint`（Biome）のプラグイン `biome-plugins/deterministic-tests.grit` が、テストの中のいまの時刻や経過時間に頼る書き方を落とす（落とす書き方の一覧はプラグインが正本）
- **形式検証**: 製品のコードを変えるときは、実装を始める前に formal-verification スキル（.claude/skills/formal-verification/SKILL.md）を読み、変える振る舞いの約束を TanStack Oracles の検査（`*.oracle.test.ts`）に書いて、決めた範囲の入力と順番をすべて調べる。対象にするかの決め方と手順は、スキルが正本
- **自分の想定の外を確かめる**: 振る舞いを足すか変えたら、実装を始める前に次の 4 つに当てはまる場面を挙げ、当てはまるものにテストを書く。これまでの総点検で見つかった不具合の多くは、このどれかの漏れだった
  - **順番**: 応答を待つ間に続けて打つ・もう一度押す、ほかのページへ移って戻る、ほかのタブや人が先に変える
  - **失敗**: 応答だけが届かずに送り直す、途中の 1 件だけが失敗する、読み込みに失敗する
  - **データ**: 0 件、続きのページがある件数、題がない、切れ目のない長い語、記号を含む語、同じ人や同じ名前の重なり
  - **ほかの画面**: 同じ部品・同じデータを使うほかの画面、非公開・下書き・ゴミ箱のノート、狭い幅（下限の 320px まで）、キーボードだけの操作
- **不具合は種類ごと直す**: 不具合を直すときは、同じ原因の箇所をリポジトリ全体で探して一緒に直し、探した範囲と結果を PR の説明に書く。機械で見分けられる種類なら、lint・型・共通のテスト・全ページの巡回（`apps/e2e/tests/every-page.spec.ts`。どのページにも、崩れやすいデータ・いくつもの幅・2 つの言語で、エラー・見た目の崩れ・読み上げの問題がないか）のどれかで再び入らないようにする。崩れ方がデータによるときは、巡回のデータ（`awkward-data.ts`）に足す
- **品質特性ごとに確かめる**: テストだけでは確かめられず、実際に動かして確かめることは verify-knowledge スキルの [release-checklist.md](./.claude/skills/verify-knowledge/release-checklist.md)（ISO/IEC 25010）が正本。振る舞いを変えたら関係する特性の項目を、リリースの前は「実機」の項目を全部確かめる。項目が足りなければ同じプルリクエストで足す
- **YAGNI**: 依頼にない機能・設定・引数・汎用化は作らない。拡張点は必要になった時点で足す
- **DRY**: 同じ知識を二か所に書かない。型と入力検証は `packages/contract` の zod スキーマから導き、画面・API・MCP で書き直さない。偶然似ているだけのコードは無理にまとめない
- **SSOT**: API の形は `packages/contract`、DB の形は `packages/db` のスキーマ、決まりは下の表の仕組みが正本。ほかの文書やコードに写さず、正本を参照する
- **小さく変える**: 1 つのプルリクエストに目的は 1 つ。リファクタリングと振る舞いの変更を同じコミットに混ぜない。`pnpm check` が通るまでを完了とする

## 仕組みで守っている決まり

破ると、右の仕組みが落ちる。決まりを変えるときは、右の仕組みを直す。同じ注意を 2 回書きたくなったら、文に書き足さず、ここに 1 行増やす。

| 決まり                                                                                                                                               | 守らせる仕組み                                                                                                                                                                                                                                |
| ---------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 中核に外部の製品を持ち込まない。依存は外から中への一方向。UI SDK は `apps/web/components/ui/` からだけ使う。計測の自動計装を使わない                 | `pnpm depcheck`（`.dependency-cruiser.cjs`）                                                                                                                                                                                                  |
| API とジョブ処理は、DB とストレージの管理者にならない利用者で動く。どの操作もその権限で足りる                                                        | `packages/db/src/roles.test.ts`、`packages/adapters/src/storage/storage.test.ts`、CI の E2E（絞った利用者で動かす）                                                                                                                           |
| テーブルに書くのは、持ち主のモジュールだけ                                                                                                           | `packages/adapters/src/table-owners.test.ts`                                                                                                                                                                                                  |
| PostgreSQL の拡張は、オンプレと Amazon RDS の両方で使えるものに限る                                                                                  | `packages/db/src/migrations.test.ts`                                                                                                                                                                                                          |
| マイグレーションの `when` は、前のものより新しい（古いと、途中まで当てた DB で黙って飛ばされる）                                                     | `packages/db/src/migrations.test.ts`                                                                                                                                                                                                          |
| 同じ接続口の実装は、入れ替えても同じ約束を守る。実装が 2 つ以上あれば、どれも共通テストを通す                                                        | 接続口ごとの共通テスト（`packages/adapters/src/*/contract.ts`）と、その通し忘れを見つける `packages/adapters/src/shared-contracts.test.ts`                                                                                                    |
| 確認を伴う操作の検査を削除したり飛ばしたりしない。検査名やファイル名を変えたら `apps/api/src/confirmation-tests.json` も更新する                     | `apps/api/src/openapi.test.ts` と CI の API ジョブで実行する `scripts/check-confirmations.mjs`                                                                                                                                                |
| 版の約束（保存した本文を失わない、確かめた内容だけを公開する）                                                                                       | 実装は `packages/adapters/src/notes/contract.ts` と `packages/core/src/usecases/notes.test.ts`。公開先と編集セッションのモデルに沿って、Core の操作の結果と保存先に渡す判定を自動照合する。照合の範囲と手順は verify-revision-sessions に従う |
| 書く画面は、どんな順番で割り込まれても書いたものを失わず、「保存済み」「公開した」と嘘を言わない                                                     | `apps/web/lib/autosave.oracle.test.ts`（起こりうる順番を、決めた手数まですべてたどる。変えるときの手順は verify-autosave スキル）                                                                                                             |
| 検証のモデルに写した製品のコードを変えたら、モデルと突き合わせる                                                                                     | `scripts/model-sync.test.ts`（写した関数の一覧は `scripts/model-sync.json`）                                                                                                                                                                  |
| API は壊れた入力を決まったエラーで断る。操作を足すと自動で増える                                                                                     | `apps/api/src/bad-input.test.ts`                                                                                                                                                                                                              |
| トークンか本人が呼べる操作と、契約にない HTTP の口には、MCP のツールか、依頼か、ない理由を決める。一覧だけを求める要求には、使えるツールだけを並べる | `apps/api/src/mcp-coverage.test.ts`、`apps/api/src/mcp.test.ts`                                                                                                                                                                               |
| 検査に挙げた操作・人・権限では、成否とエラーの code が REST と MCP で同じになる。MCP のツールの一覧と案内は、決めた大きさに収まる                    | `apps/api/src/mcp.test.ts`                                                                                                                                                                                                                    |
| 利用者が書いた文字を返す MCP のツールは、その中の指示に従わないよう伝える                                                                            | `apps/api/src/mcp.test.ts`                                                                                                                                                                                                                    |
| 画面の色・文字の大きさ・角丸は `globals.css` の `@theme` の値だけを使う                                                                              | `pnpm lint`（`biome-plugins/design-tokens*.grit`）                                                                                                                                                                                            |
| 画面の見出し（h1）は、どの画面も同じ部品（`app/page-header.tsx`）で出す                                                                              | `pnpm lint`（`biome-plugins/page-header.grit`）                                                                                                                                                                                               |
| 閉じる・やめる・決めるボタンには、×や✓のアイコンを付けない（名前だけで分かる）                                                                       | `pnpm lint`（`biome-plugins/button-icon.grit`）                                                                                                                                                                                               |
| 文字の色は、載せてよい面のどれに置いても読める明暗の差がある                                                                                         | `apps/web/app/colors.test.ts`                                                                                                                                                                                                                 |
| 描いた文字の大きさが決めた段にあり、ボタンと入力欄の高さと中身の位置と、表の同じ行の数がそろい、重ならず、主なボタンは 1 画面に 1 つまで             | `apps/e2e/tests/every-page.spec.ts`（測り方は `apps/e2e/tests/design.ts`）                                                                                                                                                                    |
| 画面の文言を直に書かない。日本語と英語でそろえる。使う場所を会社に限定しない                                                                         | `pnpm lint`（`no-hardcoded-copy.grit`）、`apps/web/i18n/messages.test.ts`                                                                                                                                                                     |
| 画面の文言・「使い方」・README などを、日本語と英語の片方だけ直して終わらせない                                                                      | Git フック（`scripts/review-gate.mjs` の `translation`。見つけ方は `scripts/translations.mjs`）                                                                                                                                               |
| 画面と「使い方」の日本語で、用語の表の「使わない言葉」を使わない（正しい使い方もある言葉は、人が見る）                                               | `apps/web/i18n/messages.test.ts`、`apps/web/app/help/manual.test.ts`                                                                                                                                                                          |
| ほかの人に見えるものを AI エージェントが変えるときは、人に確かめる                                                                                   | `apps/web/app/agent-operations.test.ts`                                                                                                                                                                                                       |
| 確かめてから変える操作を画面から呼ぶときは、409 で断られたあとの振る舞いを決めて、テストで確かめる                                                   | `apps/web/app/conflicts.test.ts`（呼ぶ画面と、断られたあとのテストの一覧）                                                                                                                                                                    |
| 「使い方」に書くボタンやメニューの名前は、画面の文言と同じ。リンクと写真の先がある                                                                   | `apps/web/app/help/manual.test.ts`                                                                                                                                                                                                            |
| 検証の手順書とスクリプトで探す画面の部品の名前は、画面の文言と同じ                                                                                   | `apps/web/app/verify-steps.test.ts`                                                                                                                                                                                                           |
| 「使い方」に写っている画面の見た目を変えたら、写真を撮り直す                                                                                         | Git フック（`scripts/review-gate.mjs` の `design`。撮り直した写真か、撮り直さない理由を書くまで記録できない）                                                                                                                                 |
| どのページにもタブのタイトルがある                                                                                                                   | `apps/web/app/page-titles.test.ts`                                                                                                                                                                                                            |
| どのページも、狭い幅・2 つの言語・文字 200% で崩れず、読み上げられる                                                                                 | `apps/e2e/tests/every-page.spec.ts`                                                                                                                                                                                                           |
| 見出しのすぐ下で、同じ言葉をくり返さない（「表示名」の見出しの下に、項目名の「表示名」）                                                             | `apps/e2e/tests/every-page.spec.ts`                                                                                                                                                                                                           |
| エディターの構文木は、どこまで読んだものを使うかを選んで読む（長い本文では途中までしかない）                                                         | `pnpm lint`（`biome.json` の `noRestrictedImports`）と型（`apps/web/lib/syntax-tree.ts`）                                                                                                                                                     |
| テストが、いまの時刻・経過時間・1 秒であきらめる待ち方・毎回違う乱数に頼らない                                                                       | `pnpm lint`（`deterministic-tests.grit`）                                                                                                                                                                                                     |
| 同時の書き込みのテストは、DB で待つ順を 1 つに決めてから結果を確かめる                                                                               | `packages/db/src/testing.ts` の `untilQueued`（順が決まらない並べ方は断る）と `packages/db/src/testing.test.ts`                                                                                                                               |
| 一度落ちたテストを、やり直して通っただけで済ませない                                                                                                 | CI の `check` の「一度落ちたテストが記録されているかの確認」（落ちたジョブの URL が issue に書かれるまで通さない）                                                                                                                            |
| 配布の設定（外に開くのは前段だけ、手元の構成はその機械の中だけ、ログの上限、秘密の値、バックアップの順と消すもの）                                   | `scripts/deploy-config.test.ts`、`scripts/backup.test.ts`                                                                                                                                                                                     |
| バックアップから戻しても、失効・無効化・狭くした公開範囲が元に戻らない                                                                               | `packages/db/src/after-restore.test.ts`                                                                                                                                                                                                       |
| 使ってよいライセンスだけを使う                                                                                                                       | `pnpm run sbom`（`license-policy.json`）                                                                                                                                                                                                      |
| 設計の説明や、試した・測った記録の文書を作らない                                                                                                     | `scripts/document-places.test.ts`（Markdown を置いてよい場所だけを通す）                                                                                                                                                                      |
| 使われなくなったファイル・export・依存は、使わなくしたプルリクエストで消す                                                                           | `pnpm unused`（`knip.jsonc`）                                                                                                                                                                                                                 |
| 見直しを終えてから push する                                                                                                                         | Git フック（`scripts/review-gate.mjs`）                                                                                                                                                                                                       |
| 自動レビューの Claude に、部外者のコメントと、GitHub への書き込みの権限を渡さない                                                                    | `scripts/claude-review.test.ts`                                                                                                                                                                                                               |
| プルリクエストにコメントできるのは、書き込みの権限のある人だけ                                                                                       | `.github/workflows/lock-pull-request.yml`。自動レビューが書く間だけ外すロックの掛け直しは `scripts/claude-review.test.ts`                                                                                                                     |
| CI が通り、レビューの指摘がすべて解決してから main にマージする                                                                                      | GitHub の main のルールセット（`check` の成功、スレッドの解決、プルリクエスト経由を必須にする）                                                                                                                                               |

## 守ること

仕組みだけでは守りきれないものと、手順。守らせる仕組みを作れたら、上の表に移す。

- 書き込みは、次の「書き込みの原則」の 3 つに従う
  1. 書き込み API は、その操作で確定した状態を同じトランザクションで返し、読み直さない
  2. クライアントは、送った内容と応答を比べてから保存済みにする
  3. 公開は、利用者が確かめたバージョン番号・公開範囲・公開中の版をまとめて照合する
- 接続口の形はこちらの言葉で定義し、SQL・S3・検索製品の型を中核に漏らさない
- Markdown の変換は閲覧時ではなく公開時（コメントは書いたとき、「このサイトについて」の案内は保存したとき）に行い、結果を DB に保存する（自動保存では変換しない）。下書きのプレビュー（`POST /preview`）は、書く画面でプレビューが見えている間に入力が止まるたび、公開の確認を開いたとき、または読む画面で「下書きを読む」を開いたときに変換して返し、保存しない。「指定した人だけ」のノートの公開範囲か共同編集者を選ぶ間は、本文で呼んだ人を調べるために、公開中の版を同じ口で変換する。下書きを節で読むか直すとき（`/notes/{id}/draft/section`）は、見出しを取り出すためだけに変換する。下書きへの修正提案（`/notes/{id}/edit-suggestions`）の登録・一覧・反映と、読者からの登録（`/notes/{id}/reader-suggestions`）では、直す所を本文から探し、文字だけの書き換えかを確かめるためだけに変換し、HTML は返さず保存もしない。ほかのノートとの関係の提案も、登録（`/notes/{id}/relation-suggestions`）と、同じ `/notes/{id}/edit-suggestions` での一覧・反映のときに、根拠の文がある節を確かめるために、見出しを取り出すためだけに変換する
- 依存・コンテナイメージ・同梱するファイルを足したり替えたりしたら、`pnpm run sbom` でライセンスを確かめる（CI でも走る）。使ってよいライセンスと例外の理由は `license-policy.json` が正本。例外を足すときは、使い方（配るか、変更するか、画面に出すか）がライセンスの条件に合うことを確かめて理由に書く
- オブジェクトストレージは S3 の標準的な操作（保存・取得・削除・情報取得・分割アップロード）だけを使う
- 管理者の権限は API トークンに付けない（利用状況の統計を読む `usage:read` だけは例外で、管理者にだけ発行する）。他人の非公開ノートはトークンでは読めない。管理者の操作は、AI が依頼し、管理者本人が画面で 1 件ずつ許したときだけ、そのログインで実行する（非公開ノートの内容を渡したときは監査ログに残る）
- 画面かメールの日本語の文章を足すか変えたら、プルリクエストを出す前に `/yomiyasu`（Skill ツールの `yomiyasu:yomiyasu`）で精査して見直す。見直す文章は、コミットしたあと `node scripts/review-gate.mjs wording` で出す。wording スキル（.claude/skills/wording/SKILL.md）の決まりと用語は yomiyasu の決まりより優先し、日本語の意味が変わったら英語も直す。終わったら `node scripts/review-gate.mjs record yomiyasu <結果のファイル>` で記録し、直した文（前 → 後）を PR の説明に書く。記録のない push は、次のデザイン・`/simplify`・形式検証・`/code-review`・`/security-review` と同じ Git フックが止める。文章を直すとコードも変わるので、この 5 つより先に行う。日本語と英語の片方だけを変えた所は `node scripts/review-gate.mjs translation` が出す。もう片方も直すか、意味が変わらず直さなくてよいなら、理由を `node scripts/review-gate.mjs record translation <結果のファイル>` で記録する（README や「使い方」など、文書だけの変更でも要る）
- 画面（`apps/web` の tsx・css）の見た目を変えるときは、実装を始める前に design スキル（.claude/skills/design/SKILL.md）で画面の型を選ぶ。実装を終えたら、変えた画面を開いて「目で見て確かめること」に 1 つずつ答え、`node scripts/review-gate.mjs record design <結果のファイル>` で記録する。直すとコードも変わるので、`/simplify` より先に行う。測れる崩れは見直しに頼らず、`apps/e2e/tests/design.ts` に足す
- コードを変えたら、実装とテストを終えたあと、プルリクエストを出す前に `/simplify origin/main...HEAD`（Skill ツールの `simplify`）で、main から変えたコードを整理する。対象は変えたコードと、それと重なる既存のコードまでにし、もっと広い整理は別のプルリクエストにする。振る舞いは変えず、テストで確かめてから、整理だけのコミットにする。終わったら `node scripts/review-gate.mjs record simplify <結果のファイル>` で記録する
- 続けて、変えた製品のコードの形式検証の結果を、`node scripts/review-gate.mjs record formal-verification <結果のファイル>` で記録する（書き方は formal-verification スキル）。検査そのものは、実装の前に書いておく
- 続けて `/code-review medium origin/main...HEAD`（Skill ツールの `code-review`）を実行する。そのあと [REVIEW.md](./REVIEW.md) の「差分の外も読んで確かめるもの」を、差分に 1 つずつ当てはめて確かめる（`/code-review` は REVIEW.md を読まないことがあり、変えた振る舞いのテスト漏れと、コメントや CLAUDE.md とのずれを見落としやすい）。見つかった問題を直し、直した所を確かめ直してから `node scripts/review-gate.mjs record code-review <結果のファイル>` で記録する。直さない指摘は、理由を PR の説明に書く
- 続けて `/security-review`（Skill ツールの `security-review`）も実行する（`origin/HEAD` がないと落ちるので、先に `git remote set-head origin main`）。見つかった問題は直してもう一度レビューし、問題がないことを確かめてから `node scripts/review-gate.mjs record security-review <結果のファイル>` で記録して push する。デザイン・`/simplify`・形式検証・`/code-review`・`/security-review` のどれでも、コードを直すとそれまでの記録は無効になるので、直した所を前の見直しの観点でも確かめて記録し直す。記録のない push は Git フックが止めるので、先に `pnpm install` でフックを入れておく。記録には、変えたファイルごとの結果を書いたファイルを渡す（書き方は、渡さずに `record` すると出る）。その見直しで実際に見たことだけを書き、`node scripts/review-gate.mjs results` の出力を PR の説明に貼る。どの見直しでも、見つけた脆弱性のうち main にあって直っていないものは、結果のファイルにも PR にも書かず、依頼を受けた会話（スレッド）で報告する。指定のコマンドやスキルを使えないときは、実施できなかった見直しを依頼者に報告する。レビューせずに記録したり、`--no-verify` で飛ばしたりしない（文書だけの変更は、日英の片方だけを変えたときを除いて対象外）
- プルリクエストはドラフトで出し、自動レビューが収束するまでドラフトのままにする（下の「プルリクエストの流れ」）
- プルリクエストに付ける動作の証拠（スクリーンショット・API の応答・計測）は、その PR の artifacts に載せる。共有フォルダーやスレッドに置くだけにしない（手順は verify-knowledge スキルの「プルリクエストに載せる」）
- 実際に動かして確かめるときは、応答の速さも確かめる。画面か API の振る舞いを変えたら、変えた操作の、押してから結果が出るまでの時間を本番のビルドで測り、変更前と変更後の値を PR に書く（手順・目安・目安を超えたときの扱いは verify-knowledge スキルの「応答の速さを確かめる」）
- 画面を変えたら、変わった部分を切り出した変更前（BEFORE）と変更後（AFTER）のスクリーンショットを 1 枚に並べ、PR の artifacts に加えて、依頼を受けた会話（スレッド）の返信にも必ず貼る。全画面を並べるだけにしない（手順は verify-knowledge スキルの「画面の変更を見せる」）
- 「使い方」（`packages/manual`）に書いてある画面や操作を変えたら、同じプルリクエストで本文（日英）と写真も直す（撮り方は verify-knowledge スキルの [features/help.md](./.claude/skills/verify-knowledge/features/help.md)）
- 上の画面へ戻るリンクは、`app/page-header.tsx` の `PageHeader` の `back` か `BackLink` で出し、「〜に戻る」と書く
- issue を登録するときは、先に create-issue スキル（.claude/skills/create-issue/SKILL.md）を読む。種類のラベルを必ず付け、不具合と改善は 1 件に混ぜずに分ける
- コメントやドキュメントは日本語で書く
- 個人開発の OSS なので、特定の会社の情報（社名、社内のシステム・人・規則・事情、本物の社内データ）を、コード・文書・コミット・プルリクエスト・issue に書かない。例やテストのデータは作ったものを使い、理由は「会社で使うとき」のように一般の言い方で書く

## プルリクエストの流れ

自動レビューが収束する（いまの head のレビューが終わり、未解決の指摘が 🟡 と 🟣 も含めて 0 件になる）までは、必ずドラフトにしておく。使っている道具の既定が ready でも、この流れを優先する。

関連する Issue があるときは、PR の本文に対応する完了条件と検証結果を書く。main 向けの PR で最後の条件まで満たす場合は、マージ時に自動で閉じるよう、対象ごとに `Closes #番号` と書く。一部だけ対応する Issue や未完了の子が残る親 Issue は `Refs #番号` で参照する。レビューで対応範囲が変わったら、マージ前に本文の指定も見直す。

1. **ドラフトで出す**: `gh pr create --draft`（REST なら `draft=true`）。ドラフトの間は自動レビューだけが走り、CI は走らない
2. **指摘を直す**: push のたびにレビューし直される。直さない指摘には理由を返信し、スレッドを解決する。レビューが「解決してよい」と返信したスレッドも、直した側が解決する（レビューのジョブには、解決に要るコードの書き込みの権限を渡していない）。「main にある脆弱性の疑い」のスレッドは件数しか書かれていないので、手元で `/security-review` の観点で調べてから解決する。分かった内容は返信に書かず、上の「守ること」のとおりに報告する。これを 0 件になるまで繰り返す。PR 側の `Claude review` は依頼だけを行う。最新のコミットに付く `review` の成功を確認する。時間切れなどで失敗したら、Actions → `Claude review (main)` で PR 番号と最新の SHA が一致する実行を開き、失敗したジョブを再実行する（`gh run rerun <実行の ID> --failed`）。`review` が付かないときは [復旧手順](./CONTRIBUTING.md#レビューとリリースの実行者を制限する) に従う
3. **ready for review にする**: `gh pr ready <番号>`。ここで初めて CI が走る
4. **CI が通ったらマージする**: テストが落ちたら、再実行する前に 8 を行う。ドラフトのときの `check`（skipped）ではなく、ready にしたあとの `check`（分けたジョブの結果をまとめたもの）の成功を確かめる。CI のあとに main が進んでいたら、main を手元で取り込み、`pnpm check` と、変えた画面に関わる E2E テストを通してからマージする（別々に通った 2 つの変更が、合わさると落ちることがある）。取り込んで直しが要らなければ、push はしない
5. **ready にしたあとに push するとき**: 直すときも main を取り込むだけのときも、先にドラフトへ戻し（`gh pr ready <番号> --undo`）、push して 2 からやり直す。閉じて開き直すときも同じ。CI とレビューは同時に始まるので、ready のままだと CI はレビューを待たずに失敗する
6. **マージ後に Issue を確認する**: 最新の本文を読み直し、確認できた完了条件にチェックを入れる。対応する項目、PR、検証した版・操作・結果、残る課題を Issue にコメントする。全条件を満たした Issue が自動で閉じたことを確かめ、開いたままなら完了として閉じる。親 Issue があれば子の状態と項目ごとの進捗を反映し、親自身の完了条件もすべて満たしたときに閉じる。
7. **CI が 5 分を超えていたら速くする**: マージしたら、4 で確かめた `check` に警告「CI が 5 分を超えた」が付いていないかを見る（`gh api repos/{owner}/{repo}/check-runs/<check の ID>/annotations`）。5 分以内なら「CI の時間」だけが付き、どちらもなければ測れていない（再実行など）。警告が付いていたら、頼まれるのを待たずに次を行う
   - 開いている issue「プルリクエストの CI が 5 分を超える」を探す。あれば警告の内容をコメントし、直すのは担当に任せる（1 日以上動きがなければ引き継ぐ）。なければ create-issue スキルに従って `bug` で登録し、自分で直す
   - 元の変更とは別のプルリクエストにする。警告に出たジョブのログで何が時間を使っているかを測ってから、そこを直す。空き待ちが長いときは、分割を増やすとさらに待つので、ジョブの数か合計の時間を減らす
   - 検査の中身・範囲・合否の基準は変えない。減らさないと 5 分に収まらないときは、直さずに依頼者に選んでもらう
   - 変更前と変更後の時間と、遅かった原因をプルリクエストに書く。警告に出たジョブが同じくらいの仕事をした実行で、「CI の時間」が 5 分以内と出たら issue を閉じる（変えたファイルによって飛ばすジョブがあるので、速くするプルリクエスト自身の CI だけでは確かめられないことがある）
8. **不安定なテストは、再実行で済ませずに直す**: 変更と関係なさそうに落ちた、やり直すと通った、たまに落ちるテストを見つけたら（CI でも手元でも）、頼まれるのを待たずに fix-flaky-test スキル（.claude/skills/fix-flaky-test/SKILL.md）に従う。元の変更をマージしたあとも、原因を突き止めて決定的に直すプルリクエストをマージするまでを、見つけた人の作業に含める

クラウドのセッションなどで `gh pr` が使えないときは、`gh api -X POST repos/{owner}/{repo}/pulls/<番号>/ccr/ready_for_review` と `.../ccr/convert_to_draft` で切り替え、スレッドは `.../ccr/comments/<コメントの ID>/resolve` で解決する。
収束する前に ready にすると、CI の「自動レビューが収束しているかの確認」が失敗する。ドラフトに戻して 2 から進める。

## コマンド

```bash
docker compose up --build   # アプリもミドルウェアもまとめてコンテナで起動（web: http://localhost:3000）

# 開発（pnpm dev で変更をすぐ反映する）ではミドルウェアだけをコンテナで起動する
pnpm install
docker compose up -d postgres versitygw create-bucket mailpit gotenberg   # PostgreSQL（pg_bigm, pgvector）、VersityGW、Mailpit（ログインのコードと通知のメールは http://localhost:8025）、Gotenberg（Word・PowerPoint の変換）
pnpm --filter @knowledge/db db:migrate
pnpm dev                    # web: http://localhost:3000 / api: http://localhost:8787/api/v1
pnpm check               # lint + typecheck + test + depcheck + unused
```

S3 互換ストレージでの共通テストは `S3_TEST_ENDPOINT=http://localhost:7070 pnpm --filter @knowledge/adapters test` で実行する。
DB を使うテストは `TEST_DATABASE_URL=postgres://knowledge:knowledge@localhost:5432/postgres pnpm --filter @knowledge/db test` で実行する（テストごとに使い捨ての DB を作って消す）。CI ではこれらも走らせる。
E2E テストは、上のミドルウェアを起動してマイグレーションを当て、`pnpm build` のあと `pnpm --filter @knowledge/e2e e2e` で実行する（初回は `pnpm --filter @knowledge/e2e exec playwright install chromium firefox webkit`。OpenSSL でテスト用の証明書を作り、HTTPS で動かす。HTTP の `pnpm dev` を使う場合は `E2E_HTTP=1 pnpm --filter @knowledge/e2e e2e --project=flows --project=sweep --project=firefox`）。1 件ごとに時間がかかるので、壊れると困る流れと全ページの巡回だけを置き、細かい場合分けは単体テストで確かめる。巡回のデータだけは、画面ではなく API で用意する。
スキーマを変えたら `db:generate` でマイグレーションを作って一緒にコミットする。CI は生成し忘れを検出する。
