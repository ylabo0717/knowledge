# このサイトについて

サイトの目的、書いてほしいこと、書かないことの案内。日英のひな形（`packages/core/src/domain/site-guide.ts`）を、API が最初に読まれたときに変換して返す。

## Sub-features

- `site-guide-api`: `GET /site-guide?locale=` が、その言語のひな形の `html` を返す。
- `site-guide-page`: `/about` が、画面の言語の案内を出す。

## How to get to it (user POV)

- ヘッダーのメニュー（自分のアイコン）の「このサイトについて」（`/about`）。
- API の `GET /site-guide`（`notes:read` のトークンか画面のセッション）。

## Driving it with verify.sh

Preconditions: `$V up` で起動し、`$V doctor` がすべて `ok` であること。

1. `T=$($V token alice notes:read)` でトークンを作る。
2. `$V capture site-guide-ja -H "authorization: Bearer $T" 'http://localhost:18787/api/v1/site-guide?locale=ja'` は 200 で、`html` に「書かないこと」がある。`locale=en` なら「What not to write」がある。
3. 画面でログインし、メニューの「このサイトについて」を開く。見出しの下に案内が出て、「使い方」のリンクで `/help` へ移る。

## Gotchas

- ひな形を直しても、API を起動し直すまで画面は変わらない。
