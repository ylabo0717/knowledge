# API トークン

画面にログインした人が、AI エージェント（MCP）やスクリプトに渡す API トークンを発行し、一覧で確かめ、失効させる。発行は名前・権限（`notes:read` / `notes:suggest` / `notes:draft` / `notes:write` / 管理者だけ `usage:read`）・有効期限の日数（1〜365、`null` で無期限）で行い、秘密の値（43 文字の base64url）を返すのは発行の応答だけ。DB には値の SHA-256 だけが残る。一覧は失効していないもの（期限切れも含む）を新しい順に返し、最終利用は 1 分の細かさで記録する（前の記録から 1 分たつまでは書き直さない）。失効は戻せず、その値は以後 401。トークンの管理は画面のログインのセッションからだけで、Bearer トークンで呼ぶと書き込みのトークンでも 403（本人に依頼することはできる。[requests.md](./requests.md)）。

## Sub-features

- `tokens-issue`: `POST /me/tokens` に `{"name","scopes","expiresInDays"}` の JSON。201 で `{id,name,scopes,createdAt,lastUsedAt:null,expiresAt,secret}`。`name` は前後の空白を除く。重なった `scopes` は 1 つにまとめる。
- `tokens-validate`: 空白だけか 101 文字以上の `name`、空の `scopes` や知らないスコープ、`expiresInDays` の 0・366・小数・文字列・指定なしは 400 で、行は増えない。
- `tokens-list`: `GET /me/tokens` が `{"tokens":[…],"revoked":[…]}`。`tokens` は自分の失効していないものだけ、`createdAt` の新しい順。期限切れも含み、秘密の値は含まない。
- `tokens-last-used`: 発行した値で API を使うと `lastUsedAt` に時刻が入る。1 分以内に何度使っても `last_used_at` は変わらない。
- `tokens-revoke`: `DELETE /me/tokens/{tokenId}` は 204 で、その値は以後 401、一覧から消える。もう失効していても 204。ほかの人のトークン・ないトークン・形の違う ID は 404（`TOKEN_NOT_FOUND`）。
- `tokens-session-only`: Bearer トークンで一覧・発行・失効を呼ぶと 403（`FORBIDDEN`、`title` が「この操作は API トークンではできません。画面にログインして行ってください。」）で何も変わらない。ログインしていなければ 401。
- `tokens-rate-limit`: 1 つのトークンで送れるのは 1 分に 600 回まで（REST・MCP・`/files`・`/html` を合わせて数える。アップロード用とダウンロード用の一時 URL は URL ごとに 1 分 600 回）。超えると 429（`TOO_MANY_REQUESTS`）と `Retry-After` で、次の 1 分にはまた使える。ほかのトークンと画面のログインは止まらない。
- `tokens-usage`: `usage:read` は管理者だけが発行でき、ほかの人は 403。管理者から外すと、そのトークンの `/usage/*` は 403 になり、MCP の統計のツールも消える。画面の権限の選択肢は、管理者にだけ「利用状況の統計のみ」と「利用状況の統計と、ノートの読み取り」が増える。
- `tokens-suggest`: `notes:suggest` のトークンは、読み取りと、下書きへの修正提案の登録・一覧・取り下げだけができる（[edit-suggestions.md](./edit-suggestions.md)）。`notes:draft`・`notes:write` には含まれないので、両方できるトークンには両方を付ける。画面の発行では、`radio "修正提案まで（下書きを読んで修正を提案できるが、書き換えはできない）"` が `notes:suggest` だけを、「下書きまで」と「書き込み可」が `notes:suggest` も付ける。
- `tokens-draft`: `notes:draft` のトークンは、読み取りと、下書きの作成・更新・添付のアップロード・プレビューだけができる。公開・公開範囲と読める人の変更・共同編集者・削除・版の復元・コメント・本・いいねなど、ほかの書き込みは REST でも MCP（`publish_note`）でも 403（`FORBIDDEN`）。前に発行した `notes:write` のトークンは変わらない。
- `tokens-revert`: `GET /me/tokens/{tokenId}/writes?since=` が、戻すと何が起きるかを `{"tokenName","notes":[{id,number,title,provisionalTitle,opening,updatedAt,revision,action,published}]}` で返し、`POST /me/tokens/{tokenId}/revert` に `{"since":<日時か null>}` を送ると一括で戻す。対象を絞る場合は同じ入力に `selected: [{id,revision}]` を加える。一覧のあとに版が進んだノートは変えない。空の配列では何も戻さない。`action` は `restore`（書く前の版に戻す）・`trash`（トークンが作ったノートをゴミ箱へ）・`republish`（下書きは戻っているが、書いた内容が公開中。何も変えない）・`keep`（あとから編集があるので変えない）。失効したトークンでも使え、失効して 30 日以内のものは `GET /me/tokens` の `revoked` に出る。
- `web-tokens-revert`: 書き込み可か下書きまでのトークンの行と「失効したトークン」の行の `link "「<名前>」の書き込みを戻す"` から `/settings/tokens/<id>/revert`。期間のリンク（既定は過去 24 時間）、ノートを題と番号（`#56`）で示し、同名のノートは番号・書き出し・更新日時で照合する。題は変更履歴（公開し直すノートは書く画面）へのリンクで、戻す前に開ける。戻せるノートは最初すべて選択済み。残すノートのチェックを外すと「まとめて戻す」が「選んだノートを戻す」に変わる。`alertdialog` で対象と件数を確認する。戻したあとも変更しないノートと再公開の案内が残る。
- `web-tokens`: 画面の `/settings/tokens`（`heading "AI とつなぐ（MCP）" [level=1]`）。ヘッダーの `button "メニュー"` の `menuitem "AI とつなぐ（MCP）"` から行く。設定（`/settings`）の `link "つなぎ方と API トークン"` からも行ける。`region "1. トークンを発行する"` の発行のフォーム、発行した値を一度だけ出す `status`（「コピー」のボタン）、一覧の `list`（名前の見出しの下に権限・作成・最終利用・有効期限・管理番号。「失効」は広い画面では右、390px では下に出て、横に送らずに押せる）、発行済みがあるときだけ出る `link "発行済みを管理"`、上の `link "設定に戻る"`、期限切れの印、行ごとの `button "「<名前>」（管理番号 <id>）を失効"`（`alertdialog "「<名前>」を失効させますか？"` で確かめる）。発行すると、フォーカスは値の欄に移る。失効させると、「発行したトークン」の見出しに移る。
- `web-token-connected`: 発行した画面を開いたまま、そのトークンで API か MCP を呼ぶと、発行した値の下の「接続を待っています…」が、読み直さなくても 5 秒以内に「接続できました」に替わり、一覧の最終利用も新しくなる。ほかのトークンを使っても替わらない。
- `web-mcp-guide`: 同じ画面の `region "2. AI エージェントに設定する"`。Claude Code にプラグインを入れるコマンド（[mcp.md](./mcp.md) の `mcp-plugin`）・トークンを入力する `/plugin configure` のコマンド・折りたたみ「自動で更新する・プラグインを使わずに接続する」の中の接続だけを登録するコマンド・そのほかの MCP クライアントの設定ファイルに貼る JSON（`mcpServers`。URL は画面のオリジンの `/mcp`）と、それぞれのコピーのボタン。トークンの値が入るのは、この JSON と `web-api-guide` のヘッダーだけで（発行する前は `<トークン>` の印）、ターミナルのコマンドには入らない。画面の `/mcp` は API へ中継するので、環境変数 `KNOWLEDGE_TOKEN` に値を入れて接続だけを登録するコマンドを実行すると、`claude mcp list` が `Connected` になる。「接続を確認する」の手順で、ノートを変更せずに `list_manual`（locale は ja）でページの一覧、統計のみなら `list_usage_metrics` で指標の一覧を受け取る。値を保存して再読み込みし、同じ管理番号で「最終利用」を確認する。
- `web-api-guide`: その下の `region "スクリプトやほかのシステムから使う（API）"`。API の URL（画面のオリジンの `/api/v1`）・ヘッダーと、それぞれのコピーのボタン、`link "API の仕様書（OpenAPI）を開く"`（`/api/v1/openapi.json`）。

## How to get to it (user POV)

- 画面のヘッダーのメニューの「AI とつなぐ（MCP）」（`/settings/tokens`）。設定の「つなぎ方と API トークン」からも行ける。ログインしていなければ `/login?next=%2Fsettings%2Ftokens` を通る。
- REST の `/api/v1/me/tokens` と `/api/v1/me/tokens/{tokenId}`（ログインのセッションの Cookie で）。

## Driving it with verify.sh

Preconditions:

- `$V doctor` がすべて `ok`。`$V sql "select count(*) from api_tokens"` が `0`。
- [auth.md](./auth.md) の手順で alice としてログインし、Cookie の秘密の値を `S` に入れておく。`C="cookie: __Host-knowledge-session=$S"`、`J='content-type: application/json'`、`A=http://localhost:18787/api/v1`。

- **発行。** `$V capture tokens-issue -X POST -H "$C" -H "$J" -d '{"name":"  検証用  ","scopes":["notes:read","notes:read"],"expiresInDays":90}' $A/me/tokens`。201、`name` が `検証用`、`scopes` が `["notes:read"]`、`secret` が 43 文字。`T=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["secret"])' .verify/evidence/<日時>/tokens-issue.body)`。
- **保存されたもの。** `$V sql "select name, scopes, length(token_hash), expires_at - created_at, last_used_at from api_tokens"` が `検証用 | {notes:read} | 64 | 90 days | （空）`。`token_hash` にも `name` にも `$T` はない。
- **使う。** `$V capture tokens-bearer-notes -H "authorization: Bearer $T" $A/notes` が 200 で、`last_used_at` が入る。続けて 3 回使っても `last_used_at` は変わらない。`GET /me/tokens`（`-H "$C"`）の `lastUsedAt` も同じ時刻。
- **トークンでは管理できない。** `-H "authorization: Bearer $T"` で `GET /me/tokens`、`-H "$J"` を付けた `POST /me/tokens`、`DELETE /me/tokens/<id>` はどれも 403 で上の `title`。`api_tokens` は 1 行のまま、`revoked_at` は空。
- **失効。** `$V capture tokens-revoke -X DELETE -H "$C" $A/me/tokens/<id>` が 204。`Bearer $T` の `GET /notes` は 401、`GET /me/tokens` は `{"tokens":[],"revoked":[…]}`、`revoked_at` が入る。同じ要求をもう一度送っても 204。
- **書き込みを戻す。** `W=$($V token alice notes:write)` で、本人（`-H "$C"`）が作ったノートを `W` で書き換え、別のノートを `W` で作る。`$V capture tokens-writes -H "$C" $A/me/tokens/<id>/writes` に `restore` と `trash` が並び、版は増えない。`$V capture tokens-revert -X POST -H "$C" -H "$J" -d '{"since":null}' $A/me/tokens/<id>/revert` のあと、`note_revisions` に `human | restore` の版が 1 つ増え、作ったノートの `deleted_at` が入る。もう一度送ると `{"notes":[]}`。`-H "authorization: Bearer $W"` では 403。
- **ほかの人のトークン。** `$V token bob notes:write` のあと、bob のトークンの `id`（`$V sql "select t.id from api_tokens t join users u on u.id = t.user_id where u.handle = 'bob'"`）を alice の Cookie で `DELETE` すると 404（`TOKEN_NOT_FOUND`）。ない UUID と `not-a-uuid` も 404。bob のトークンは使えるまま。
- **入力の誤り。** `name` が空白だけ、`scopes` が `[]`、`expiresInDays` が `0`、`expiresInDays` なしの `POST` はどれも 400 で、`api_tokens` は増えない。
- **画面。** playwright で `/settings/tokens` を開き、alice でログインして戻る。`textbox "名前"` に名前を入れ、`radio "書き込み可（公開・公開範囲の変更・削除もできる）"` を選び（`combobox "有効期限"` は既定で 90 日）、`button "発行する"`。`status` に値と「トークンの値が表示されるのは今回だけです。」の注意が出て、`button "コピー"` で「コピーしました」。`listitem` に「書き込み可」「未使用」。発行時の管理番号を控える。値が見えている間は次を発行できない。発行した値で API を使ってから `button "設定を終えて値を隠す"` を押すと `status` は消え、最終利用に時刻が出る。`link "発行済みを管理"` で一覧へ移り、控えた管理番号と照合する。`$V sql "update api_tokens set expires_at = now() - interval '1 minute' where name = '<名前>'"` のあと読み込み直すと「期限切れ」の印。`button "「<名前>」（管理番号 <id>）を失効"` で `alertdialog "「<名前>」を失効させますか？"` が開く。権限・最終利用・管理番号が一覧と一致する。`button "キャンセル"` か Esc なら行は残り、フォーカスが「失効」に戻る。`button "失効させる"` を押すと行が消えて、その値は 401。

## Gotchas

- 発行の API はログインのセッションからだけなので、ほかの人のトークンを手早く作るときは `$V token` を使う。
- `capture` の `tokens-issue.body` には秘密の値がそのまま残る。外に貼るときは伏せる。
- `combobox "有効期限"` はブラウザーの `select` ではないので、playwright の `selectOption` は使えない。押して開いた `option "無期限"` などを押す。
- playwright のスクリーンショットは入力欄に `caret-color: transparent` を一時的に書き込む。描画を流している途中に撮ると、React が hydration の食い違いをコンソールに出すことがある。画面の不具合ではない。
