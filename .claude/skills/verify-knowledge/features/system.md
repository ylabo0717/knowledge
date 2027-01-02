# 死活確認と API の仕様書

API が動いているかを確かめる死活確認と、契約（`packages/contract`）から生成した OpenAPI の仕様書。AI エージェントやほかのシステムは、仕様書を読んで API の形を知る。

## Sub-features

- `system-health`: `GET /api/v1/health` が `{"status":"ok"}` を返す。
- `system-ready`: `GET /api/v1/health/ready` が、DB・ストレージ・ジョブ処理・イベントの配信がすべて使えれば `{"status":"ok"}`、どれかがだめなら 503 `NOT_READY` を返す。使えない部分は API のログの `part` に出る。
- `system-openapi`: `GET /api/v1/openapi.json` が OpenAPI の仕様書を返し、契約のルートのうち画面サーバー専用のもの（`/internal/...`）を除いたすべてと、`/notes/{id}.md` と `/notes.zip`、`/me/notes.zip` が載っている。
- `system-openapi-security`: 仕様書の操作ごとの `security` から、認証の要らない操作・トークンでできる操作（要るスコープ）・画面のセッションだけの操作・管理者だけの操作を見分けられる。
- `system-openapi-request`: 仕様書どおりに作った要求が通る。更新と公開の `If-Match` は必須、ファイルを受け取る操作は `multipart/form-data` だけを示す。
- `system-openapi-problem`: 仕様書でも、エラーの応答の型が `application/problem+json` になっている。

## How to get to it (user POV)

- 監視ツールが `GET /api/v1/health/ready` を呼ぶ。コンテナのヘルスチェックが `GET /api/v1/health` を呼ぶ。
- 開発者や AI エージェントが `GET /api/v1/openapi.json` を読む。

## Driving it with verify.sh

Preconditions:

- `$V doctor` がすべて `ok`。

- **死活確認。** `$V capture system-health http://localhost:18787/api/v1/health`。ステータス 200、本文 `{"status":"ok"}`、`content-type: application/json`。
- **利用できるかの確認。** `$V capture system-ready http://localhost:18787/api/v1/health/ready`。200。起動して 1 分ほどは、ジョブがまだ 1 度も終わっていないので 503。`docker stop` でストレージか PostgreSQL を止めると 503 になり、動かすと 200 に戻る。
- **仕様書を取る。** `$V capture system-openapi http://localhost:18787/api/v1/openapi.json`。ステータス 200。
- **全ルートが載っている。** `jq -r '.paths | keys[]' .verify/evidence/*/system-openapi.body`。`/auth/code`、`/auth/login`、`/auth/logout`、`/health`、`/me`、`/notes`、`/notes/{id}` 、`/notes/{id}.md`、`/notes.zip`、`/me/notes.zip` などが出て、`/internal/notes/{id}/html` は出ない。
- **認証の条件。** `jq -c '.paths | [.["/health"].get, .["/notes/{id}"].get, .["/me/tokens"].get, .["/admin/users"].get] | map(.security)' .verify/evidence/*/system-openapi.body`。`[[],[{"bearerAuth":["notes:read"]},{"sessionCookie":[]}],[{"sessionCookie":[]}],[{"sessionCookie":["admin"]}]]`。
- **必須の If-Match。** `jq '.paths["/notes/{id}"].patch.parameters[] | select(.name == "if-match").required' .verify/evidence/*/system-openapi.body`。`true`。
- **送信形式。** `jq -c '[.paths["/attachments"].post, .paths["/me/avatar"].put] | map(.requestBody.content | keys)' .verify/evidence/*/system-openapi.body`。`[["multipart/form-data"],["multipart/form-data"]]`。
- **エラーの型。** `jq '.paths["/notes/{id}"].get.responses["404"].content | keys' .verify/evidence/*/system-openapi.body`。`["application/problem+json"]` だけが出る。
- **副作用がない。** `$V sql "select count(*) from notes"`。`0` のまま。

## Gotchas

- 仕様書の `servers` は `/api/v1` なので、`paths` のキーには `/api/v1` が付かない。
- 仕様書に載せるのは `/api/v1` のルートだけ。`/mcp` は仕様書の外にある（[MCP](./mcp.md)）。
- `If-Match` を省いた更新と公開は、仕様書では必須でも、400 ではなく 428 で返る。
