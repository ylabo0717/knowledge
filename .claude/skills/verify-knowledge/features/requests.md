# 本人への依頼

AI エージェントやスクリプト（API トークン）が、トークンではできない操作を本人に依頼する。依頼しただけでは何も変わらない。本人が `/requests/<ID>` を開き、だれからの依頼か、何をどの対象に行うかを確かめて実行すると、本人のログインで 1 回だけ実行され、依頼した側が結果を受け取る。トークンの権限は広がらない。

## Sub-features

- `requests-list`: `GET /requestable-operations` が、依頼できる操作の名前・書き込むか・最近のログインが要るかを返す。`?operation=` を付けると、入力の JSON Schema と説明も返す。
- `requests-create`: `POST /operation-requests` に `{"operation","input"}`。201 で `state` が `pending`、`url` が本人の画面。形の違う入力、知らない項目、64 KiB を超える入力は 400、If-Match の要る操作で `headers.if-match` がなければ 428。書き込む操作には `notes:write` が要り、`me.tokens.create` で頼めるのは依頼するトークンが持つ権限まで（どちらも 403）。待っている同じ依頼を送り直すと、同じ `id` が返る。1 つのトークンの依頼が 100 件残っていれば 429 `TOO_MANY_OPERATION_REQUESTS`。
- `requests-state`: `GET /operation-requests/{id}` の `state` は `pending`・`running`・`succeeded`・`failed`・`cancelled`・`expired`・`unknown`。`input`・`result`・`error` は、依頼したトークンと本人の画面にだけ返す。ほかの人には 404 `REQUEST_NOT_FOUND`。30 分で `expired`、2 時間ほどで消える。
- `requests-waiting`: `GET /operation-requests` が、本人の画面にだけ、いま実行できる依頼を新しい順に返す（トークンには 403）。画面では、ヘッダーのベルに数が足され（`button "通知（AI からの依頼 1 件）"`）、開くと通知の上の `region "確認を待っている AI からの依頼"` のリンク（何をする依頼かと、対象のノートの番号とタイトル、依頼元・期限）から依頼の画面へ移れる。「すべて既読にする」では消えず、実行かキャンセルをするとすぐ、期限が切れるか失効すると次の読み直し（1 分以内）で消える。
- `requests-cancel`: `POST /operation-requests/{id}/cancel`。依頼したトークンか本人だけ。
- `requests-approve`: `GET …/review` の `target`（対象のいまの中身）、`current`（変更する操作のいまの値）、`seen` を確かめ、`POST …/approve` に `{"seen"}`。セッションからだけ。対象が変わったか、なくなっていれば 409 `REQUEST_TARGET_CHANGED`、最近ログインしていなければ 403 `RECENT_LOGIN_REQUIRED` で、どちらも依頼は `pending` のまま。操作が断られたら 200 で `state` が `failed`。もう終わっていれば、実行せずにいまの状態を返す。
- `requests-avatar`: `me.avatar.set` の input は `{"headers":{"if-match"},"attachmentId"}`。画像は、先に添付ファイルとしてアップロードする。種類か大きさが合わなければ、確かめる画面で理由が出て実行できない。
- `requests-export`: `me.exportZip` は `notes:read` で依頼できる。本人が実行すると、`result.path` が `/api/v1/operation-requests/{id}/file` になる。このパスは `create_download_url` に渡して受け取る（依頼したトークンだけ。依頼から 2 時間以内）。Bearer トークンやログインで直接開いても 404。
- `requests-share`: `notes.publish`・`notes.changeVisibility`・`notes.addReader` は、秘密情報の可能性がある文字列でトークンが断られた（422 `SECRETS_REFUSED`）ときに依頼する。`review` の `secrets` に見つけたものが入り、画面に警告が出る。実行すると、確かめたものとして扱う。
- `requests-admin`: 応答の `adminOnly` が `true` の操作（`admin.*` と `notes.exportZip`）は、管理者のトークンだけが依頼できる（ほかは 403）。依頼したあとに管理者でなくなると、`review` は対象を返さず `error.code` が `FORBIDDEN`、`approve` は 409 で、依頼は `pending` のまま。実行したあとに管理者でなくなると、`result` は `null` になり、ZIP も 403。`admin.notes.get` は、ほかの人の非公開ノートの題を確認の画面に出さず、実行すると監査ログに `note.read_by_admin` が残る。`admin.users.transferNotes` は `expected` を省くと、引き継げるノートと公開中の本をすべて画面に並べ、並べたものだけを引き継ぐ。
- `requests-settings`: サイトの設定（`admin.settings.*`・`admin.loginSettings.*`・`admin.mailSettings.*` など）。`*.update` の input は設定の画面の API と同じで、変える前の設定を `base` に入れる。`review` の `current` がいまの値、`next` が依頼の input を保存する形にそろえた値（大文字と小文字、前後の空白など。画面はこれと比べて「変更なし」を出す）、`diffs`（案内とメールの本文だけ）が行ごとの差分。確かめたあとにほかの管理者が変えると 409 `REQUEST_TARGET_CHANGED`、`base` がいまの設定と違えば実行しても `CONFLICT` で `failed`。`password` と `clientSecret` は input に入れると 400 で、要るときは `review` の `secretInput` に出る。`approve` に `{"seen","secretInput"}` で送る。要るのに送らなければ 422 で `pending` のまま。環境変数で決めた設定は `review` の `error.code` が `SETTING_MANAGED_BY_ENV`。
- `requests-operations`: 稼働状況と Webhook（`admin.deliveries.*`・`admin.semanticIndex.*`・`admin.webhooks.*`・`admin.attachments.usage`・`admin.version`）。`*.retry` は、自動ではやり直さなくなったもの（Webhook は次の送信を待っているもの）だけができ、ほかは `review` の `error.code` が `NOTHING_TO_RETRY`。実行しても乗せただけなので、`result` は `{"accepted":true,"note":"…"}` で、成功したかは `note` のとおり一覧で確かめる。`admin.webhooks.create` と `rotateSecret` の署名の値は `approve` の応答の `secret` にだけ入り、`result` と `GET /operation-requests/{id}` には出ない。`rotateSecret` の `result` には送り先の URL も入れない（キーを含むことがある）。`create` の確認の画面には、登録する形にそろえた URL が出る。SSO の発行者と意味検索のサーバーの URL も、実際につなぐ形で出る。
- `web-requests`: 画面の `/requests/<ID>`（`heading "依頼の確認" [level=1]`、操作の名前の `heading [level=2]`、対象と内容、操作の名前のボタンと `button "キャンセル"`）。実行すると `status` に結果が出る。発行したトークンの値は、この画面にだけ、実行した直後にだけ出る。読み直すと、失効させて発行し直す案内が出る。

## How to get to it (user POV)

- 依頼する: MCP の `list_requestable_operations`・`request_operation`・`get_operation_request`・`cancel_operation_request`（[mcp.md](./mcp.md)）か、Bearer トークンで上の REST。
- 確かめる: 応答の `url` をブラウザーで開く。ログインしていなければログインの画面を通って戻る。ヘッダーのメニューには入口がない。

## Driving it with verify.sh

Preconditions:

- `$V doctor` がすべて `ok`。
- `W=$($V token alice notes:write)`、`R=$($V token alice notes:read)`。`mcp`・`tool` の関数は [mcp.md](./mcp.md) のもの。
- [auth.md](./auth.md) の手順で alice の Cookie を用意し、ブラウザーでもログインしておく。

- **依頼する。** `tool requests-create "$W" request_operation '{"operation":"me.tokens.create","input":{"name":"新しい連携","scopes":["notes:read"],"expiresInDays":30}}'`。`structuredContent.state` が `pending`。`$V sql "select count(*) from api_tokens"` は増えていない。もう一度送っても `id` が同じ。
- **読むだけのトークンでは広げられない。** 同じ依頼を `$R` で送ると `isError: true` と `FORBIDDEN`。
- **本人が確かめる。** `url` を開く。「有効期限」が「30 日」、「権限」が「読み取りのみ」。「発行する」を押すと、`status` に「実行しました」と値が出る。ログインから 15 分を過ぎていれば、本人確認のリンクが出て、別のタブでログインし直すと同じ依頼を実行できる。
- **結果を受け取る。** `tool requests-get "$W" get_operation_request '{"id":"<id>"}'`。`state` が `succeeded`、`result` に名前と権限。応答にも `$V sql "select outcome from operation_requests"` にも、画面に出た値はない。
- **対象が変わる。** `me.update` で `{"locale":"en"}` を依頼し、画面を開いたまま、別のタブの設定で言語を選ぶ。「変更する」を押すと「確認したあとに対象が変わったため」と出て、いまの言語が出し直される。もう一度押すと変わる。
- **完全に削除する。** ゴミ箱のノートの `trashGeneration`（`list_trash`）を付け、`{"operation":"notes.purge","input":{"params":{"id":"<id>"},"headers":{"if-match":"\"1\""}}}` を依頼する。画面にタイトルと書き出しが出て、「完全に削除」を押すとゴミ箱から消える。
- **自分のノートの ZIP。** `$R` で `{"operation":"me.exportZip","input":{"mode":"all"}}` を依頼し、画面で「ZIP を渡す」を押す。`get_operation_request` の `result.path` を `create_download_url` に渡し、返った `url` を `curl` すると ZIP が届く。キャンセルした依頼のパスでは 404。
- **警告を確かめて公開する。** 本文に `AKIA` で始まる作り物のキーを書いたノートを `publish_note` すると `SECRETS_REFUSED`。同じ内容で `notes.publish` を依頼すると、画面に「秘密情報（…）の可能性がある文字列が見つかりました」と行が出て、「公開する」で公開される。下書きで[ほかのノートとの関係](links.md)が変わっていれば、公開したあとの関係の相手と条件も画面に出る（すべて外したなら「ほかのノートとの関係」が「なし」）。
- **管理者の操作。** bob を管理者にし、bob のトークンで `{"operation":"admin.users.disable","input":{"id":"<carol の id>"}}` を依頼する。画面に carol の名前とメールアドレス、いまの状態（有効）が出て、「無効にする」で無効になり、監査ログに残る。alice のトークンでは `FORBIDDEN`。
- **サイトの設定。** 管理者のトークンで `admin.mailSettings.get` を依頼して実行し、結果の設定を `base` にして `admin.mailSettings.update` を依頼する。画面で、変わる項目にだけ「現在: …」が付く。パスワードの欄を空のまま押すと、理由が出て依頼が残る。入力して押すと変わり、`GET /operation-requests/{id}` にもサーバーのログにも、入力した値が出ない。
- **Webhook。** 管理者のトークンで `{"operation":"admin.webhooks.create","input":{"url":"https://hooks.example.com/knowledge"}}` を依頼する。「追加する」で `whsec_` で始まる値が画面にだけ出て、`get_operation_request` の `result` にはない。送るのに失敗した送り先の `admin.webhooks.retry` を実行すると「再送を受け付けました」と出て、失敗していない送り先では実行のボタンが出ない。再送・交換・削除の確認には、「追加した日時」と「最後に届いた日時」も出る（同じ URL の送り先を見分けるため）。
- **キャンセル。** 別の依頼を画面で「キャンセル」すると、`get_operation_request` が `cancelled`。

## Gotchas

- 依頼したトークンを失効させると、待っている依頼は `expired` になる。`me.tokens.revoke` で自分自身を失効させる依頼は実行でき、結果は同じ人のほかのトークンか画面で読む（ほかのトークンには `state` だけ）。
- `auth.logout` を実行すると、確かめた画面もログインの画面に移る。
- WebMCP のエージェントには、この画面の部品を出さない（[web-agent.md](./web-agent.md)）。
