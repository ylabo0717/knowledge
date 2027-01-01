# このサイトについて

サイトの目的、書いてほしいこと、書かないことの案内。最初は日英のひな形（`packages/core/src/domain/site-guide.ts`）が出て、管理者が全体設定で言語ごとに書き換えられる。

## Sub-features

- `site-guide-api`: `GET /site-guide?locale=` が、その言語の `{html, markdown, updatedAt, startHere}` を返す。ひな形のままの言語は `updatedAt` が `null`。
- `site-guide-mcp`: MCP の `get_site_guide`（引数は `locale`）は `{markdown, updatedAt, startHere}`（`includeHtml: true` なら `html` も）。`/mcp` の案内と、`create_note`・`update_note` の説明が、書く前に読むよう伝える。
- `site-guide-page`: `/about` が、画面の言語の案内を出す。書き換えた言語には更新した日時、管理者には `link "編集する"` も出る。
- `site-guide-edit`: `GET /admin/settings/site-guide` は `{ja, en, startHere, startHereTitle, defaults}`。`PATCH` は `{ja, en, startHere, base: {ja, en, startHere}}` で、すぐ `/about` に出る。先に変わっていれば 409 `CONFLICT`、変換できない長さなら 422 `BODY_TOO_COMPLEX`。`defaults` と同じ文を送ると、その言語はひな形に戻る。監査ログは `settings.site_guide_changed`。トークンは 403。画面は `/admin/settings` のタブ `link "このサイトについて"`。
- `site-guide-start`: 最初に読むノートか本（`startHere` の `{kind, id}`）を、`textbox "「はじめての方へ」に表示するノートか本"` に URL で入れて選ぶ。「公開」で公開したことのあるもの以外は 422 `START_HERE_UNAVAILABLE`。`GET /site-guide` は、いま「公開」のときだけ題を付けて返し、そうでなければ読める人にも `null`。選んだあとに「公開」でなくなると、設定の画面に「削除されたか、公開範囲が変わったため、表示されていません。」と出る。
- `site-guide-links`: 案内の `[[タイトル]]` は、だれでも読める公開したノートだけにリンクする。保存した管理者の非公開ノートには、題が同じでもつながらない。管理画面の「プレビュー」も同じ（`POST /preview` の `publicLinks`）。
- `site-guide-files`: 案内に入れた画像とファイルは、上げた人が書き入れたものだけを、ログインした全員が読める。案内から消すと読めなくなり、24 時間後に片付く。

## How to get to it (user POV)

- ヘッダーのメニュー（自分のアイコン）の「このサイトについて」（`/about`）。
- まだ開いていない人には、トップの「はじめての方へ」（[web-home.md](./web-home.md) の `web-home-welcome`）。
- MCP の `get_site_guide`。
- API の `GET /site-guide`（`notes:read` のトークンか画面のセッション）。

## Driving it with verify.sh

Preconditions: `$V up` で起動し、`$V doctor` がすべて `ok` であること。

1. `T=$($V token alice notes:read)` でトークンを作る。
2. `$V capture site-guide-ja -H "authorization: Bearer $T" 'http://localhost:18787/api/v1/site-guide?locale=ja'` は 200 で、`html` に「書かないこと」がある。`locale=en` なら「What not to write」がある。
3. 画面でログインし、メニューの「このサイトについて」を開く。見出しの下に案内が出て、「使い方」のリンクで `/help` へ移る。
4. 管理者（alice）で `/admin/settings/about` を開き、画像を添付して「保存する」を押す。ほかの人（bob）の `/about` に画像が出る。「初期の文面に戻す」を押して保存すると、ひな形に戻り、更新した日時が消える。
5. 2 つの画面で `/admin/settings/about` を開き、両方で保存する。あとの方は保存されず、最新の設定が下に出る。

## Gotchas

- ひな形を直しても、API を起動し直すまで画面は変わらない。
