---

name: verify-knowledge
description: knowledge（ナレッジ共有サービス）を実際に起動して、API（REST /api/v1 と /mcp）・ジョブ処理・画面の振る舞いを外から操作して確かめ、証拠を残すときに使う。API・ジョブ処理・画面・マイグレーションを変えたあと、テストだけでなく本物のアプリで動くことを示したいとき、プルリクエストに動作の証拠を付けたいとき（証拠は PR の artifacts に載せる）に読む。
---

# knowledge を起動して振る舞いを確かめる

PostgreSQL・VersityGW（S3 互換）・Mailpit（SMTP）をコンテナで、偽物の TEI（意味検索の埋め込み）・API（Hono）・ジョブ処理（pg-boss）・画面（Next.js）を手元のプロセスで、開発用（`pnpm dev`）とは別のポートとデータで起動し、curl とブラウザーで操作して証拠を残す。操作はすべて `scripts/verify.sh` を通す。

いまの段階（2026-11）で実装されている振る舞いは、死活確認・OpenAPI の仕様書・エラーの形・セキュリティヘッダー・ジョブ処理のキュー登録と編集セッションの区切り・画面のトップと、Bearer トークンでのノートの作成・下書きの取得・一覧・更新（`If-Match`）・公開（`POST /notes/{id}/publish`）、メールのコードでのログインと Cookie のセッション（`/auth/code`・`/auth/login`・`/auth/logout`・`/me`）、画面のログイン・ノートを書く（自動保存は本人だけの下書き）・公開する・読む、アウトボックスのイベントの配信と `GET /search` の全文検索（`target=withAttachments` で添付ファイルの文字も）、Bearer トークンでの MCP（`/mcp`）のノートの検索・読み書き・公開、ノートの項目 `tags` で付けるタグと書く画面のタグの欄、`GET /tags` のタグの一覧と件数、画面のタグの一覧（`/tags`）とタグのノートの一覧（`/tags/<タグ>`）、公開するときの本文の `[[リンク]]` の解決と `GET /notes/{id}/backlinks`・MCP の `get_backlinks`・読む画面の「このノートへのリンク」、公開のときのフィードの判定と `GET /feed`・画面のトップの「フィード」、`PUT` / `DELETE /notes/{id}/like` のいいねと読む画面のいいねのボタン、`GET` / `POST /notes/{id}/comments`・`PATCH` / `DELETE /comments/{id}` のコメントと読む画面のコメントの欄、`POST /notes/{id}/views` とトークンでの取得（REST と MCP）の閲覧の記録（`note_views`）と、読む画面を 5 秒表示したときの送信、10 分ごとの閲覧の集計（`note_daily_stats`）と 90 日より前の記録の削除・`GET /me/insights` のマイページの数字と画面のマイページ（`/me`）、ログインのセッションでの API トークンの発行・一覧・失効（`/me/tokens`）と画面の `/settings/tokens`、公開範囲の変更（`PUT /notes/{id}/visibility`）・ゴミ箱に移す（`DELETE /notes/{id}`）・戻す（`POST /notes/{id}/restore`）・ゴミ箱の一覧（`GET /trash`）・1 件ずつ完全に消す（`DELETE /trash/{id}`）と、30 日後に完全に消すジョブ、読む画面の公開範囲の切り替えと「ゴミ箱に移す」、画面のゴミ箱（`/trash`）、画像のアップロード（`POST /attachments`。位置情報などのメタデータを除いて保存する）と読める人にだけ返す本体（`GET /files/{id}/{ファイル名}`）、書く画面への画像の貼り付けと落とす操作、版の一覧（`GET /notes/{id}/revisions`）・版の全文と差分（`GET /notes/{id}/revisions/{number}?diff=`）・過去の版への復元（`POST /notes/{id}/revisions/{number}/restore`）と、読む画面・書く画面の「履歴」からの画面の版の一覧・差分と全文・「このバージョンに戻す」、コメント・返信・いいねの通知のメール（Mailpit で受け取る）、本人の下書きの一覧（`GET /me/drafts`）とヘッダーの「最近の下書き」・書く画面の編集位置の再開、タグと人のフォロー（`/tags/{tag}/follow`・`/users/{handle}/follow`・`GET /me/follows`・`GET /me/follows/notes`）とトップの「フォロー中」。機能の一覧と確かめ方は [features/README.md](./features/README.md) にある。

## 起動（Launch）

前提: Node.js 26 以上、pnpm 10、Docker（Compose v2.24 以上。上書きファイルで `!override` を使う）。依存が入っていなければ先に `pnpm install`。

```bash
.claude/skills/verify-knowledge/scripts/verify.sh up
```

`up` がやること（空のデータから使える状態まで）:

1. Compose のプロジェクト `knowledge-verify` で `postgres`・`versitygw`・`mailpit`・`gotenberg` を起動する。ポートは `compose.verify.yml` で開発用から外す。ボリュームもプロジェクトごとに分かれるので、開発用のデータには触れない。
2. TCP で `knowledge` DB に `select 1` が通るまで待つ。ヘルスチェック（`pg_isready`）は初期化中の一時サーバーでも通るので、それだけでは待たない。
3. バケット `knowledge` を作る（`create-bucket` サービス）。
4. `pnpm --filter @knowledge/db db:migrate` でマイグレーションを当てる（拡張 pg_bigm と vector もここで入る）。
5. 偽物の TEI（`scripts/fake-tei.mts`。`POST /embed` に文字の 2-gram で決まる 512 次元のベクトルを返す。本物のモデルはクラウドのコンテナから取りに行けないため）、API（`NODE_ENV=production`、ログは 1 行 1 件の JSON）、ジョブ処理（同じく JSON。`EMBEDDING_URL` に偽物の TEI を渡す）、画面（`next dev`。`API_URL` に検証の API を渡し、ブラウザーからの `/api/v1` と `/files` をそこへ中継させる）を、それぞれ新しいプロセスグループで起動し、グループの番号を `.verify/run/<名前>.pid` に記録する。
6. 使える状態になるまで待つ。偽物の TEI は `POST /embed` がベクトルを返すこと、API は `GET /api/v1/health` が `{"status":"ok"}`、ジョブ処理は `pgboss.schedule` に定期実行（区切り、意味検索の埋め込み、ログインの記録の掃除、ゴミ箱の完全削除、閲覧の集計、通知のメール、添付ファイルの中身の読み取り、Word・PowerPoint の変換、ストレージの使わない実体の回収）が入ったこと、画面はトップに「ナレッジ共有サービス」が出ること。

最後に次の行が出れば準備完了（初回はイメージのビルドとダウンロードで数分、2 回目以降は 30 秒ほど）:

```
[verify] 起動した。API: http://localhost:18787/api/v1 / 画面: http://localhost:13000 / DB: postgres://knowledge:knowledge@localhost:15432/knowledge
```

| もの                                                   | 検証用の既定 | 開発用（`pnpm dev`） | 変える環境変数     |
| ------------------------------------------------------ | ------------ | -------------------- | ------------------ |
| PostgreSQL                                             | 15432        | 5432                 | `VERIFY_PG_PORT`   |
| VersityGW                                              | 17070        | 7070                 | `VERIFY_S3_PORT`   |
| SMTP（Mailpit）                                        | 11025        | 1025                 | `VERIFY_SMTP_PORT` |
| 届いたメール（Mailpit の画面と API）                   | 18025        | 8025                 | `VERIFY_MAIL_PORT` |
| 偽物の TEI（意味検索の埋め込み）                       | 18080        | —                    | `VERIFY_TEI_PORT`  |
| 偽物の ID プロバイダー（`VERIFY_SSO=true` のときだけ） | 18090        | —                    | `VERIFY_IDP_PORT`  |
| API                                                    | 18787        | 8787                 | `VERIFY_API_PORT`  |
| 画面                                                   | 13000        | 3000                 | `VERIFY_WEB_PORT`  |

本物のモデルの TEI（ruri-v3）で確かめるときは、その TEI を先に起動し、`VERIFY_EMBEDDING_URL`・`VERIFY_EMBEDDING_MODEL`・`VERIFY_EMBEDDING_MODEL_REVISION`・`VERIFY_EMBEDDING_MIN_SIMILARITY` を付けて `up` する（偽物の TEI は起動しない。手順と照合・評価・計測のスクリプトは [features/semantic-index.md](./features/semantic-index.md) の「本物のモデル（ruri-v3）」）。

ポートを変えたら、`doctor`・`capture`・`down` にも同じ環境変数を渡す。

### 並べて動かせるか

- 開発用の `docker compose up` とは並べて動かせる（ポート・コンテナ・ボリュームが別）。
- 同じチェックアウトで `pnpm dev` の画面が動いているときは、`up` が断る。`apps/web/.next` を共有してしまうため。止めるか、`git worktree add` で別のチェックアウトを作ってそちらで動かす。
- 検証用のインスタンスは 1 チェックアウトに 1 つ。`up` は前回のプロセスが残っていると断る。
- 別のチェックアウト（`git worktree add`）どうしなら並べて動かせる。片方で `VERIFY_PROJECT`（Compose のプロジェクト名）とすべての `VERIFY_*_PORT` を変え、`up`・`doctor`・`capture`・`page`・`sql`・`token`・`login`・`down` と `node scripts/webmcp.mjs`（`VERIFY_MAIL_PORT` を読む）のすべてに同じ値を渡す（付け忘れると、もう一方の DB・API を黙って操作し、`down` ならそのコンテナとボリュームを消す）。export せず、コマンドごとに付ける。クラウドのコンテナでは、`cloud-postgres-image.sh` にも同じ `VERIFY_PROJECT` を付けて `<プロジェクト名>-postgres` のイメージを作る（2 回目は層が残っていて速い）。手元では `up` がそのチェックアウトの `docker/postgres/Dockerfile` からビルドする。

## 点検（Doctor）

何かおかしいと思ったら、操作の前にまず実行する。読み取りだけで、何も変えない。

```bash
.claude/skills/verify-knowledge/scripts/verify.sh doctor
```

コンテナ、DB への TCP 接続、マイグレーションの数（`packages/db/drizzle/*.sql` と `drizzle.__drizzle_migrations` の行数）、拡張、各プロセスの生存、ポートを持っているのが記録したプロセスグループか、各サービスの応答を確かめ、いまのコミットと証拠の置き場を表示する。どれか 1 つでも `NG` なら終了コード 1。`NG` のまま操作しない。`down` してから `up` し直す。

## 操作（Drive）

API は curl で操作する。`capture` は curl の引数をそのまま受け取り、要求・応答ヘッダー・本文・ステータスを証拠の置き場に保存して、本文を表示する。

```bash
V=.claude/skills/verify-knowledge/scripts/verify.sh
$V capture health http://localhost:18787/api/v1/health
$V capture notes-get-400 'http://localhost:18787/api/v1/notes/x?format=pdf'
```

標準入力も curl に渡るので、大きな本文は `--data-binary @-` で流し込める。

画面は Playwright（Chromium）で開く。`page` はスクリーンショット・ARIA のスナップショット・応答ヘッダー・コンソールのエラーと警告を保存する。playwright はリポジトリの直下からは読めない（依存にあるのは `apps/e2e` だけ）ので、グローバルに入っているものを使う（無ければ `npm i -g playwright && npx playwright install chromium`）。画面の言語はブラウザーの言語で決まるので、自分でブラウザーを開くスクリプトには `locale: 'ja-JP'` を付ける（付けないと英語の画面になる）。

```bash
$V page web-home /
```

DB の中身（副作用の確認）は `sql` で見る。検証用の DB にだけつながる。

```bash
$V sql "select name, cron, timezone from pgboss.schedule order by name"
```

ログは `.verify/run/{api,worker,web,tei,migrate}.log`。API とジョブ処理は 1 行 1 件の JSON なので `grep '"level":"ERROR"'` で探せる。

API トークンは `token` で作る。検証用の DB にユーザー（なければ）とトークンを直接書き、トークンの値を表示する。保存するのは値の SHA-256 だけ。発行の API（`POST /me/tokens`）はログインのセッションからだけ使えるので、ほかの人のトークンを手早く作るときはこちらを使う。発行の API と画面の確かめ方は [features/tokens.md](./features/tokens.md)。

```bash
W=$($V token alice notes:write)
$V capture notes-get -H "authorization: Bearer $W" http://localhost:18787/api/v1/notes/<id>
```

`capture` の `request.txt` にはトークンの値がそのまま残る。証拠の置き場は `.gitignore` 済みだが、外に貼るときは値を伏せる。ログインのセッションは `login` で作る。`<ユーザー名>@example.com` にコードを送り、Mailpit に届いたコードでログインして、セッションの値を表示する（同じアドレスに送れるのは 15 分に 5 回まで）。

```bash
SA=$($V login alice)
curl -H "cookie: __Host-knowledge-session=$SA" http://localhost:18787/api/v1/me
```

確かめ方の詳細は [features/auth.md](./features/auth.md)。画面からのログインと、ログインのあとのページの操作は [features/web-notes.md](./features/web-notes.md)。`page` はログインしていないブラウザーで開く。

## 証拠（Evidence）

証拠は `.verify/evidence/<up した日時>/` にまとまる（`.gitignore` 済み。`doctor` が場所を表示する）。`down` で各プロセスのログもここに写してから止めるので、止めたあとも残る。

証拠の基準:

- 利用者と同じ道を通る。画面なら画面、API なら公開している HTTP のルート。内部の関数を直接呼んだり、テスト用の口を足したりしない。
- 操作と、その結果の状態の両方を残す。最後の画面だけでは足りない。`capture` の要求と応答、操作の前後の `sql` の結果を並べる。
- 見える結果と一緒に副作用を確かめる。書き込みなら行が増えたか（失敗した要求なら増えていないか）、ジョブなら `pgboss` の行、ファイルなら VersityGW のバケット。
- モックは使わない。DB もストレージも本物を使う。外部の製品（メール、AI の API など）が入ったら、接続口（`packages/core` の ports）の向こう側だけを差し替える。
- 501 は「実装されていない」ことの証拠であって、機能が動いた証拠ではない。機能の地図に書いた到達点に届かなければ、失敗として報告する。

### 応答の速さを確かめる

画面か API の振る舞いを変えたら、正しく動くことと一緒に、応答が遅くないことを確かめる。操作の結果が正しくても、待たせる変更は見落とされるため。

1. 画面を本番のビルドに入れ替える。`next dev` は先読みをせず、開いたときにコンパイルもするので、速さの確かめには使わない。

   ```bash
   $V web-prod
   ```

2. 変えた操作を、押してから結果が出るまで測る。押すものと、押したあとに出るものを CSS のセレクターで渡す。

   ```bash
   SA=$($V login alice) node .claude/skills/verify-knowledge/scripts/timing.mjs http://localhost:13000/ 'main li a[href^="/notes/"]:not([href$="/edit"])' .note-body
   ```

   API は `capture` が応答までの秒数を表示する。

3. 目安は、押してから結果が出るまでの中央値が 200ms 以内。超えたとき、または変更前（main）より遅くなったときは、何を待っているかを突き止め、直してからマージする。直せないときは、そのわけを PR に書く。ログインのメールや添付ファイルの中身の読み取りのように待つと分かっている処理は、結果ではなく、受け付けたことが見えるまでを測る。
4. 変更前と変更後の値を `report.md` に並べ、PR の本文にも中央値を書く。

測った時間は機械の速さで変わるので、手元の確かめにだけ使う。CI のテストには入れない（CLAUDE.md「テストは決定的に」）。

### プルリクエストに載せる

プルリクエストに付ける証拠は、その PR の artifacts（PR の「Artifacts」のタブ）に載せる。レビューする人が GitHub だけで見られるようにするためで、プロジェクトの共有フォルダーに置くだけ、スレッドに貼るだけにはしない。

1. 証拠の置き場（`.verify/evidence/<日時>/`）に `report.md` を書く。確かめた項目と結果（OK / NG）、操作の手順、要求と応答、操作の前後の `sql`、スクリーンショットを並べる。画像は `![読む画面](./web-home.png)` のようにレポートからの相対パスで参照する。長い応答やログは `<details>` に畳む。
2. 載せる。名前を省くと「動作の証拠」。

   ```bash
   node .claude/skills/verify-knowledge/scripts/pr-artifact.mjs <PR の番号> .verify/evidence/<日時>/report.md
   ```

   Markdown を HTML に変え、画像を data: URI で埋め込んだ 1 つの HTML（`embedded_html`）にして、`PUT /repos/{owner}/{repo}/pulls/{番号}/artifacts/{名前}` で送る。PR の head のコミットに結びつける。送る前に `--dry-run` で HTML を標準出力に書いて確かめられる。

3. PR の本文の「確かめたこと」には結果の要約を書き、詳しくは Artifacts のタブの「動作の証拠」にあると添える。
4. push したあとに確かめ直したら、同じ名前で載せ直す。古い版は artifact の履歴に残り、新しい版が新しい head に結びつく。確かめ直していないなら載せ直さない（古いコミットの証拠だと分かるままにする）。計測など別の観点の証拠は、名前を分けて載せる。
5. 本文（HTML）の大きさには上限がある（2026-12 に試した限り、15 MB は通り 20 MB は 422 `body exceeds the size limit`）。base64 で 4/3 倍になるので、画像は合わせて 10 MB ほどに収める。超えるなら、要る画面に絞るか、名前を分けて載せる。

artifacts はリポジトリを読める人なら誰でも見られる。スクリプトはトークン（`knw_…`）・`authorization: Bearer` の値・トークンの発行の応答の `secret`・セッションの Cookie の値を伏せるが、それ以外の秘密（パスワード、外の API のキーなど）はレポートに書かない。見るには GitHub の Feature preview で「Pull Request Artifacts」を有効にする（2026-12 時点で公開プレビュー）。

### 画面の変更を見せる

画面を変えたら、変更前と変更後のスクリーンショットを、PR の artifacts に加えて、依頼を受けた会話（スレッド）の返信にも必ず貼る。全画面を 2 枚並べるだけでは、どこが変わったかを見る人が探すことになり、見落とされる。

1. 同じ操作・同じデータ・同じ幅（1280px と 390px）で、変更前（`git stash` か main）と変更後を撮る。
2. 変わった部分を切り出し、BEFORE を上、AFTER を下に並べた 1 枚にする。`--clip` は画像のピクセルで、前と後を同じ位置で切る。`$V page` は倍率 1 で撮るので CSS の値のまま、`deviceScaleFactor: 2` で撮った画像なら CSS の値の 2 倍にする。下の例は幅 1280px・倍率 2（画像の幅 2560px）で撮ったトップの、上の人気のタグの帯を切り出す。範囲が画像からはみ出すと、画像の大きさを示して止まる。

   ```bash
   node .claude/skills/verify-knowledge/scripts/compare-shots.mjs before/home-1280.png after/home-1280.png compare-home.png --clip 480,180,1600,180
   ```

3. 比較の画像を返信に添付し、何がどう変わったかを 1 行ずつ添える。全画面のスクリーンショットは、要るときだけ一緒に付ける。

## 後片付け（Cleanup）

```bash
.claude/skills/verify-knowledge/scripts/verify.sh down
```

記録したプロセスグループだけを止め（名前で探して止めることはしない）、Compose のプロジェクト `knowledge-verify` のコンテナとボリュームを消し、`.verify/run/` を消す。`.verify/evidence/` は消さない。失敗した試行のあとも必ず `down` してから次の `up` をする。

証拠を消したいときは、中身を確かめてから `.verify/evidence/<日時>/` を自分で消す。

リリースの前に実機で確かめる項目は [release-checklist.md](./release-checklist.md) にある。

## 補助のスクリプト（Helpers）

| ファイル                          | 使い方                                                                                                                                                                                                        |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scripts/verify.sh`               | `up` / `web-prod` / `doctor` / `capture <名前> <curl の引数…>` / `page <名前> [パス]` / `sql '<SQL>'` / `token <ユーザー名> <スコープ…>` / `down`。引数なしで使い方を表示                                     |
| `scripts/timing.mjs`              | `SA=<セッション> node scripts/timing.mjs <URL> <押すもの> <出るもの> [回数]`。押してから出るまでの時間を測る（「応答の速さを確かめる」）                                                                      |
| `scripts/page.mjs`                | `node scripts/page.mjs <URL> <出力先（拡張子なし）>`。`verify.sh page` が呼ぶ                                                                                                                                 |
| `scripts/fake-tei.mts`            | `tsx scripts/fake-tei.mts <ポート> [断る文字]`。偽物の TEI（[features/semantic-index.md](./features/semantic-index.md)）。`verify.sh up` が起動する                                                           |
| `scripts/fake-idp.mts`            | `tsx scripts/fake-idp.mts <ポート> <画面のオリジン>`。偽物の ID プロバイダー（[features/auth.md](./features/auth.md) の「SSO」）。`VERIFY_SSO=true verify.sh up` が起動する                                   |
| `scripts/webmcp.mjs`              | `node scripts/webmcp.mjs <画面の URL> <ノートの ID> <出力先>`。画面の WebMCP のツールを決まった手順で呼ぶ（[features/web-agent.md](./features/web-agent.md)）                                                 |
| `scripts/semantic/`               | 本物のモデルの TEI での照合（`tei-match.py`）・評価（`eval.mts` と `eval-set.json`）・時間の計測（`latency.mts`）（[features/semantic-index.md](./features/semantic-index.md) の「本物のモデル（ruri-v3）」） |
| `scripts/pr-artifact.mjs`         | `node scripts/pr-artifact.mjs <PR の番号> <レポート.md> [名前] [--dry-run]`。証拠のレポートを PR の artifacts に載せる（上の「プルリクエストに載せる」）                                                      |
| `scripts/compare-shots.mjs`       | `node scripts/compare-shots.mjs <前.png> <後.png> <出力.png> [--clip x,y,幅,高さ]`。変わった部分を切り出し、変更前と変更後を上下に並べた 1 枚にする（上の「画面の変更を見せる」）                             |
| `scripts/cloud-postgres-image.sh` | claude.ai のクラウド環境でだけ使う。PostgreSQL のイメージを作る（下の「つまずきやすいところ」）                                                                                                               |
| `compose.verify.yml`              | `docker-compose.yml` に重ねてポートを外す上書き。`verify.sh` が使う                                                                                                                                           |

`verify.sh` は Docker を sudo なしで使えないときは `sudo -n docker` に切り替える（クラウドのコンテナなど）。

## つまずきやすいところ

- claude.ai のクラウド環境では、Docker のデーモンが止まっていて、`docker/postgres/Dockerfile` が使う Debian・PGDG の apt ミラーと GitHub のアーカイブにも出られないので、`up` がイメージのビルドで失敗する。先に `sudo dockerd > /tmp/dockerd.log 2>&1 &` でデーモンを起動し、`scripts/cloud-postgres-image.sh` で同じ中身のイメージを `knowledge-verify-postgres` の名前で作っておく。`up` はビルドを飛ばしてそれを使う。リポジトリの Dockerfile は書き換えない。
- `next dev` は `cacheComponents` と `partialPrefetching` の警告を出すが、起動には関係ない。画面の CSP は開発中だけ `'unsafe-eval'` を含む。本番の値を確かめるときは `next build` と `next start` を使う（`verify.sh web-prod`）。
- API は起動時に `DATABASE_URL`・`SETTINGS_SECRET`・`S3_BUCKET`・`S3_REGION` を読み、無ければ起動しない。`up` が検証用の DB の URL を渡し、メールと S3 は `.env.example` の値の接続先だけを検証用のポートに変えて渡す。`token` で先に作った人と `login` した人は、アドレス（`<ユーザー名>@example.com`）が同じなら同じユーザーになる。

## 機能の地図

[features/README.md](./features/README.md) を読んでから操作する。機能を足したり変えたりしたら、同じプルリクエストで地図も直す（`/pstack:maintain-verification-skill`）。
