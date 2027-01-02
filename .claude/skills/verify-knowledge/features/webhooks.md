# Webhook（外部連携）

ノートに変更があったことだけを、管理者が登録した URL へ 1〜2 秒で知らせる。受け取った側は、自分のトークンで `GET /changes`（[changes.md](./changes.md)）を読む。送り先は `webhooks` の行で、どこまで知らせたかを `delivered_seq`（`note_changes.seq`）に持つ。

## Sub-features

- `webhooks-create`: `POST /admin/webhooks`（`{"url"}`）は 201 で `{"webhook","secret"}`。`secret`（`whsec_…`）が出るのは、ここと `rotate-secret` の応答だけ。http と https のほか・ユーザー名やパスワード付き・`#` 付き・2000 文字を超える URL は 400。
- `webhooks-first`: 足した直後に、変更がなくても 1 回送る。
- `webhooks-signal`: 公開・公開範囲の変更・ゴミ箱への出し入れ・「この情報は古い」の切り替えのあと 1〜2 秒で `POST` が届く。本文は `{"type":"notes.changed","at"}` だけで、題・本文・ノートの ID は出ない。続けて起きた変更は 1 回にまとまる。下書きの保存だけでは送らない。
- `webhooks-slow`: 返事の遅い送り先があっても、ほかの送り先には次の変更が 1〜2 秒で届く。遅い送り先へ同時に送るのは 1 つまで（ジョブ処理を 2 つ動かしても）で、待っている間の変更は、返事が来てからまとめて 1 回送る。`SIGTERM` では返事を待って記録してから止まる。
- `webhooks-signature`: `webhook-id`・`webhook-timestamp`・`webhook-signature`（Standard Webhooks）。
- `webhooks-rotate`: `POST /admin/webhooks/<id>/rotate-secret` は `{"webhook","secret","previousUntil"}`。`previousUntil`（24 時間後）までは前の値でも署名し、`webhook-signature` に新しいものから空白で区切って並べる。もう一度交換しても、前の値の期限は変わらない。なければ 404 `WEBHOOK_NOT_FOUND`。
- `webhooks-secret-stored`: DB の `webhooks.secret` と `previous_secrets` は `SETTINGS_SECRET` で暗号化した値で、`whsec_` は出ない。`SETTINGS_SECRET` を替えると送らずに `SECRET_UNREADABLE` になり、交換すると、再送の時刻を待たずに送り直す（前の値は使えないので `previousUntil` は null）。
- `webhooks-retry`: 2xx のほか（転送も）・10 秒の時間切れ・つながらない・送れないアドレスは失敗。`attempts` が増え、`lastError` に分類、`nextAttemptAt` が 1・2・4・8・16・32・60 分後（その後は 60 分おき）。`POST /admin/webhooks/<id>/retry` は待たずに次の配信で送る（204。待っていなければ何もしない。なければ 404 `WEBHOOK_NOT_FOUND`）。
- `webhooks-address`: `127.0.0.1`・`localhost`・`169.254.169.254`・`[::1]` などへは送らず、`ADDRESS_NOT_ALLOWED`。
- `webhooks-allowed-hosts`: `OUTBOUND_ALLOWED_HOSTS` を渡して起動すると、ないホストは足すとき 422 `HOST_NOT_ALLOWED`。足したあとで外して（空にすると限らなくなるので、最後の 1 つなら `none` にして）起動し直すと、送らずに `lastError` が `HOST_NOT_ALLOWED`。
- `webhooks-delete`: `DELETE /admin/webhooks/<id>` は 204（もうなくても）。
- `webhooks-audit`: 監査ログの `webhook.created`・`webhook.secret_rotated`・`webhook.deleted`。`detail` は URL のオリジン（`https://host:port`）だけ。パスとクエリーに合言葉を入れる送り先があるため。
- `webhooks-auth`: 一般の人のセッションと、トークン（管理者のものでも）は 403。
- `web-webhooks`: `/admin/webhooks` の欄 `textbox "送り先の URL"` と `button "追加"`（`data-agent-confirm`）。足すと `status` に `whsec_…` と `button "コピー"`（読み込み直すと消える）。応答が届かなければ、足せたかを別のタブの一覧で確かめてもらう文を出す。表の状態は「未送信」「届いている」「失敗（<わけ>）」と「次の送信: <日時>」。失敗している行にだけ `button "<URL> に今すぐ再送"`、どの行にも `button "<URL> の署名の値を交換"` → `alertdialog "署名を確認するための値を交換しますか？"` → `status` に新しい値と期限、`button "<URL> を削除"` → `alertdialog "この送り先を削除しますか？"`。

## How to get to it (user POV)

- 管理者（alice）でログインし、マイページの `link "管理画面"` → `navigation "管理画面のメニュー"` の `link "Webhook"`。
- 受け取る側は、登録した URL で待つ HTTP のサーバー。

## Driving it with verify.sh

Preconditions:

- `$V doctor` がすべて `ok`。`S=$($V login alice)`、`C="cookie: __Host-knowledge-session=$S"`、`J='content-type: application/json'`、`A=http://localhost:18787/api/v1`、`W=$($V token bob notes:write)`。
- 受け取る側のサーバー。`127.0.0.1` には送らないので、この機械のほかのアドレスを使う（`H=$(hostname -I | cut -d' ' -f1)`）。`STATUS` は返す状態、`SECRET` は署名を確かめる値。別の端末で動かす。

```bash
STATUS=500 SECRET= node -e '
const { createHmac } = require("node:crypto");
require("node:http").createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const { "webhook-id": id, "webhook-timestamp": at, "webhook-signature": signature } = req.headers;
  const key = Buffer.from((process.env.SECRET ?? "").slice("whsec_".length), "base64");
  const expected = `v1,${createHmac("sha256", key).update(`${id}.${at}.${body}`).digest("base64")}`;
  console.log(new Date().toISOString(), req.method, req.url, id, body, signature.split(" ").includes(expected) ? "署名 OK" : "署名 NG");
  res.writeHead(Number(process.env.STATUS)).end();
}).listen(18099);
'
```

- **足して、失敗を見る。** `$V capture webhooks-create -X POST -H "$C" -H "$J" -d "{\"url\":\"http://$H:18099/hooks?key=k1\"}" $A/admin/webhooks` が 201。1〜2 秒で受け取る側に 1 行（まだ `SECRET` がないので「署名 NG」）。`$V capture webhooks-failing -H "$C" $A/admin/webhooks` は `attempts` 1・`lastError` `HTTP_500`・`nextAttemptAt` が 1 分後で、`secret` は出ない。
- **直して再送する。** 受け取る側を止め、`STATUS=204 SECRET=<応答の secret>` で動かし直す。`$V capture webhooks-retry -X POST -H "$C" $A/admin/webhooks/<id>/retry` が 204。1〜2 秒で、さっきと同じ `webhook-id` の行が「署名 OK」で届く。一覧は `attempts` 0・`lastError` null・`lastDeliveredAt` あり。
- **値を交換する。** `$V capture webhooks-rotate -X POST -H "$C" $A/admin/webhooks/<id>/rotate-secret` のあと bob のノートを公開すると、受け取る側は前の `SECRET` のままで「署名 OK」。応答の新しい `secret` で動かし直しても「署名 OK」。`$V sql "select secret, previous_secrets from webhooks"` に `whsec_` は出ない。
- **変更を知らせる。** bob のノートを公開する（[notes.md](./notes.md)）と 1〜2 秒で 1 行。`$V sql "select delivered_seq, (select max(seq) from note_changes) from webhooks"` の 2 つが同じ。変更がなければ何も届かない。
- **送れないアドレス。** `http://127.0.0.1:18099/` を足すと `lastError` が `ADDRESS_NOT_ALLOWED` で、受け取る側には何も届かない。
- **断る。** `ftp://…`・`https://u:p@…`・`…#x` は 400。`-H "authorization: Bearer $W"` の `GET` と `POST` は 403。どれも `select count(*) from webhooks` が増えない。
- **遅い送り先。** 受け取る側を、`/slow` にだけ 8 秒待ってから 204 を返すようにして動かし直し、`/hooks` のほかに `/slow` も足す。公開を 3 秒おきに 4 回続けると、`/hooks` には毎回 1〜2 秒で届き、`/slow` には前の返事のあとにだけ届く。
- **消す。** `$V capture webhooks-delete -X DELETE -H "$C" $A/admin/webhooks/<id>` が 2 回とも 204。`$V sql "select action, detail from audit_logs where action like 'webhook.%' order by created_at"` の `detail` はオリジンだけで、`/hooks` も `?key=k1` もない。
- **ログ。** `grep 'Webhook' .verify/run/worker.log`。`へ知らせた` と `へ知らせられなかった`。`/hooks` も `?key=k1` も `whsec_` も出ない。
- **画面。** `/admin/webhooks` で上の流れ（追加・コピー・失敗・今すぐ再送・署名の値の交換・削除）を行い、1280px と 390px で横にはみ出さないことを見る。`/admin/audit-logs` に「Webhook の送り先（<オリジン>）を追加」と「…の署名の値を交換」。

## Gotchas

- 追加・再送・交換のあと、一覧はすぐと 3 秒後の 2 回だけ自分で読み直す。それより遅く出た結果（時間切れなど）は、読み込み直すまで出ない。読み込み直すと `whsec_…` は消えるので、先に写す。
- `webhooks-create` と `webhooks-rotate` の応答には秘密の値がそのまま残る。外に貼るときは伏せる（`pr-artifact.mjs` は `"secret"` の値を伏せる）。
- 送っている途中の送り先には `webhooks.sending_until`（送り始めの 30 秒後）が入り、結果を記録すると空になる。送っている途中でジョブ処理を `SIGKILL` すると、その送り先へ送り直すのは 30 秒たってから。
