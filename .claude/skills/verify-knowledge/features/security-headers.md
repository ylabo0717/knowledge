# セキュリティヘッダー

API と画面は、すべての応答にセキュリティヘッダーを付ける。API は何も読み込ませない CSP（`default-src 'none'`）、画面は自分のオリジンだけを許す CSP（枠だけは、本文に載せた動画のサイトも許す）。

## Sub-features

- `headers-api`: API の応答（成功もエラーも）に CSP・`X-Content-Type-Options`・`X-Frame-Options`・`Referrer-Policy` が付く。
- `headers-web`: 画面の応答に CSP・`X-Content-Type-Options`・`Referrer-Policy`・`Permissions-Policy` が付き、`X-Powered-By` が付かない。

## How to get to it (user POV)

- ブラウザーや API クライアントが、どのルートでも応答ヘッダーを受け取る。

## Driving it with verify.sh

Preconditions:

- `$V doctor` がすべて `ok`。

- **API の成功の応答。** `$V capture headers-api-ok http://localhost:18787/api/v1/health`。`.verify/evidence/*/headers-api-ok.headers.txt` に `content-security-policy: default-src 'none'; frame-ancestors 'none'`、`x-content-type-options: nosniff`、`x-frame-options: DENY`、`referrer-policy: no-referrer`。
- **API のエラーの応答。** `$V capture headers-api-error http://localhost:18787/api/v1/no-such-path`。404 でも同じ 4 つのヘッダーが付く。
- **画面。** `$V page headers-web /`。`.verify/evidence/*/headers-web.headers.txt` に `content-security-policy`（`default-src 'self'` から始まり `frame-ancestors 'none'` を含む）、`x-content-type-options: nosniff`、`referrer-policy: same-origin`、`permissions-policy: camera=(), microphone=(), geolocation=()` があり、`x-powered-by` がない。
- **CSP に違反していない。** `.verify/evidence/*/headers-web.console.txt` に `Content Security Policy` を含む行がない。

## Gotchas

- `up` の画面は `next dev` なので、CSP の `script-src` に `'unsafe-eval'` が入る。本番では入らない。本番の値を確かめるときは `next build` と `next start` で起動し直す（いまの `verify.sh` にはない）。
- `curl -I`（HEAD）では Next.js が別の経路を通ることがある。画面のヘッダーは `page` の GET の結果で確かめる。
