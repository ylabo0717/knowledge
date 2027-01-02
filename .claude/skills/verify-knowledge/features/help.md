# 使い方（/help）

このサービスの使い方を、画面の写真付きで読むページ。本文と画像は `packages/manual/` にあり、API が起動するときにデータベースの `manual_pages` を丸ごと入れ替える。

## Sub-features

- `help-list`: `GET /manual?locale=ja` は、`packages/manual/src/index.ts` に書いた順の一覧を返す。分類が `admin` のページは、画面にログインした管理者にだけ並ぶ（管理者のトークンでも並ばない）。
- `help-find`: `GET /manual?locale=ja&q=公開` は、題か本文に言葉を含むページだけを、題に含むものから返す（`match` は `GET /books` と同じ）。
- `help-page`: `GET /manual/{slug}?locale=ja` は題と変換済みの HTML と、写真を除いた Markdown を返す。画像には縦横が付く。ないページは 404 `MANUAL_PAGE_NOT_FOUND`。
- `help-replace`: API を起動し直すと、消したページは消え、直したページは新しい中身になる。変換に失敗したときは前のページを残し、API はそのまま起動する。
- `web-search-help`: 検索の結果（`/search`）の上に `region "使い方"`。言葉が一致したページを 3 件まで 1 行に並べる。書いた人・タグ・期間・タイトルのみ・ブックマーク内で絞ったときと、続きのページには出ない。
- `mcp-help`: MCP の `list_manual`（引数は `GET /manual` と同じ）と `get_manual_page`（1 ページ。`html` は `includeHtml: true` のときだけ）。
- `web-help`: 画面の言語（日本語・英語）に合ったページと画像が出る。画像を押すと拡大する。

## How to get to it (user POV)

- ヘッダーのメニュー（自分のアイコン）の「使い方」（`/help`）。
- ノートがまだないときのトップと「自分のノート」、管理画面（`/admin`）の案内のリンク。
- `/help/<slug>` を直接開く。
- API の `GET /manual` と `GET /manual/{slug}`（`notes:read` のトークンか画面のセッション）。

## Driving it with verify.sh

Preconditions: `$V up` で起動し、`$V doctor` がすべて `ok` であること。

1. `T=$($V token alice notes:read)` でトークンを作る。
2. `$V capture help-list -H "authorization: Bearer $T" 'http://localhost:18787/api/v1/manual?locale=ja'` は 200 で、`getting-started` が先頭に並ぶ。
3. `$V capture help-page -H "authorization: Bearer $T" 'http://localhost:18787/api/v1/manual/getting-started?locale=ja'` は 200 で、`html` の `img` に `width` と `height` がある。
4. 画面でログインし、メニューの「使い方」から「ノートを 1 つ読んで、1 つ書いてみる」を開く。写真がすべて出て、押すと拡大する。

### ページを書く

読む人が、写真を見ながらそのとおりに操作できればよい。読まないと使えない画面を、説明で補わない（先に画面を直す）。

1. 置く所を決める。直す機能のページがあれば、そこを直す。新しい機能は、合うページに 1〜2 文で収まればそこへ、収まらなければ 1 機能 1 ページで足す。ほかのページから案内する。ページを足すときは、`packages/manual/src/index.ts` の一覧、`pages/{ja,en}/<slug>.md`、`apps/e2e/manual/<slug>.shots.ts` を足す。
2. 題は、やりたいことを読む人の言葉で書く。手順は 1 つに 1 操作で、場所、操作、結果の順に書く。段落は 1〜2 文にし、画面を見れば分かることは書かない。
3. 太字は、画面に出る文言だけに使う（画面とずれるとテストが落ちる）。つまずきやすい所があれば、最後の「うまくいかないとき」に書く。
4. 1 文ずつ、コードか実際の画面と照らし合わせる。できないことと、しないと起きること（公開し直すまで元のまま、など）を落とさない。
5. 写真は 1 枚に番号を 1〜4 つまで付け、次の「画面の写真を撮り直す」の手順で撮る。

### 画面の写真を撮り直す

画面の見た目や文言を変えて写真が古くなったら、撮り直して一緒にコミットする。写真の中の番号は本文の番号と対応する。

1. いつもの開発用のポートで起動し、画面を本番のビルドにする（撮影は `http://localhost:3000` を開く）。`export VERIFY_WEB_PORT=3000 VERIFY_API_PORT=8787 VERIFY_MAIL_PORT=8025 VERIFY_PG_PORT=5432 VERIFY_S3_PORT=7070 VERIFY_SMTP_PORT=1025 VERIFY_SMTP_URL= VERIFY_LOGIN_EMAIL_DOMAINS=` のあと、`$V up` と `$V web-prod`。最後の 2 つは、メールとログインの設定を管理画面で変えられるようにする（撮る前に `apps/e2e/manual/setup.ts` が設定する）。
2. `pnpm --filter @knowledge/e2e manual`。`packages/manual/images/{ja,en}/` が書き換わる。1 ページだけなら `pnpm --filter @knowledge/e2e manual -g <slug>`。`claude-code` のページは端末の写真も撮るので、`claude`（Claude Code）と `tmux` が要る。空のホームフォルダーで本物の Claude Code を開き、GitHub からプラグインを入れる。手元の設定とログインは使わない。答えの文だけは台本（`apps/e2e/manual/claude-code.shots.ts`）どおりに返す偽物のモデルが出す。
3. 写真を目で確かめる。枠が指すものと、本文の番号が合っているか。動く画像（`.webp`）は、最初・途中・最後のコマを並べて見る。操作の途中で隣のものまで隠れるなど、最後のコマだけでは気づかないことがある。
4. `git diff --stat` で、変わった写真を見る。アイコンの色とノートの番号は撮るたびに変わるので、見せたい所が変わっていない写真まで差分に出る。`git checkout -- <写真>` で戻し、見せたい所が変わった写真だけをコミットする。

ドラッグや貼り付けのように、動きがないと伝わらない操作は、`shots.ts` の `film` で動く画像（`.webp`）にする。ほかは番号の付いた写真にする。1 回の長さは 5 秒ほどにする（3 回くり返して止まる）。操作は、本文の文だけでも分かるように書く（AI が読む本文には画像が入らない）。

## Gotchas

- 本文を直しても、API を起動し直すまで画面は変わらない。画像は、画面をビルドし直すまで（`pnpm dev` なら起動し直すまで）変わらない。
- 写る人のログインのコードは、1 人に 15 分で 5 通までしか送れない。続けて撮り直して「コードの送信回数が上限に達しました」で止まったら、`$V sql 'delete from login_attempts'` で数え直す。
- 撮影は一覧にノートが並んだ画面も撮る。ほかの検証で作ったノートがあると写り込むので、`$V down` と `$V up` で空にしてから撮る。
