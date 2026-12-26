# エラーの応答

API はエラーをすべて RFC 9457 の `application/problem+json` で返す。`type` は `about:blank`、`title` に日本語の説明、`code` にエラーの種類、`data` に補足（入力の検証なら問題の一覧）。利用者（画面・AI・スクリプト）は `code` で見分ける。

## Sub-features

- `api-errors-not-found`: 存在しないパスは 404、`code` は `NOT_FOUND`。
- `api-errors-bad-request`: 入力の検証に失敗すると 400、`code` は `BAD_REQUEST`、`data.issues` に問題の一覧。
- `api-errors-too-large`: 本文が 1MiB を超えると 413、`code` は `PAYLOAD_TOO_LARGE`。

## How to get to it (user POV)

- 打ち間違えたパスを呼ぶ。
- クエリや本文に契約に合わない値を送る。
- 大きすぎる本文を送る。

## Driving it with verify.sh

Preconditions:

- `$V doctor` がすべて `ok`。
- `$V sql "select count(*) from notes"` が `0`。

- **存在しないパス。** `$V capture api-errors-not-found http://localhost:18787/api/v1/no-such-path`。ステータス 404、`content-type: application/problem+json`、本文 `{"type":"about:blank","title":"ページが見つかりません","status":404,"code":"NOT_FOUND"}`。
- **入力の検証。** `$V capture api-errors-bad-request 'http://localhost:18787/api/v1/notes/x?format=pdf'`。ステータス 400、`code` が `BAD_REQUEST`、`data.issues[0].path` が `["format"]`。
- **大きすぎる本文。** `head -c 1048577 /dev/zero | tr '\0' a | $V capture api-errors-too-large -X POST -H 'content-type: application/json' --data-binary @- http://localhost:18787/api/v1/notes`。ステータス 413、本文 `{"type":"about:blank","title":"本文が大きすぎます","status":413,"code":"PAYLOAD_TOO_LARGE"}`。
- **上限ちょうどは通る。** `head -c 1048576 /dev/zero | tr '\0' a | $V capture api-errors-at-limit -X POST -H 'content-type: application/json' --data-binary @- http://localhost:18787/api/v1/notes`。413 にはならない（JSON として読めないので 400）。
- **副作用がない。** `$V sql "select count(*) from notes"` が `0` のまま。`grep -c '"level":"ERROR"' .verify/run/api.log` が `0`（想定内のエラーは記録しない）。

## Gotchas

- 400 の `title` は oRPC の英語の既定文（`Input validation failed`）のまま。日本語でないことは、いまの実装どおり。
- 1MiB の判定はバイト数。日本語の本文は 1 文字が 3 バイトになる。
- `capture` は curl の終了コードではなく HTTP のステータスを `status.txt` に書く。接続できなかったときは `000`。
