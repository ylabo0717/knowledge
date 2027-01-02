# MCP

AI エージェントは `/mcp` に Bearer トークンでつなぎ、ツールでノートを探し・読み・書き・公開する。各ツールは REST の手続きを同じプロセスの中で呼ぶだけなので、権限・スコープ・エラーは REST と同じ。トークンからの書き込みなので、版は AI の版になる。状態を持たない Streamable HTTP で、2025 年版の仕様のクライアント（`initialize` から始めるもの）にも答える。

## Sub-features

- `mcp-auth`: トークンがないか使えなければ、`initialize` の時点で 401 と `WWW-Authenticate: Bearer`。ログインのセッションの Cookie は読まない。画面のオリジンのほかの `Origin` が付いていれば、使えるトークンがあっても 403。
- `mcp-tools`: `tools/list` には、トークンの権限で使えるツールだけが並ぶ。API の操作とツールの対応は `apps/api/src/mcp-coverage.test.ts` が正本。`notes:write` のトークンなら `search_notes`・`list_notes`・`get_note`・`get_draft`・`create_note`・`update_note`・`publish_note`・`list_tags`・`get_backlinks`・`get_note_connections`・`list_books`・`get_book`・`list_manual`・`get_manual_page`・`get_site_guide`・`get_attachment`・`get_attachment_details`・`create_attachment_upload_url`・`create_download_url`・`preview_markdown` と、下の `mcp-request`・ `mcp-history`・`mcp-mine`・`mcp-section`・`mcp-people`・`mcp-reactions`・`mcp-manage` のもの。`list_tags` は `GET /tags` と同じ（[tags.md](./tags.md)）、`get_backlinks` は `GET /notes/{id}/backlinks`、`get_note_connections` は `GET /notes/{id}/connections` と同じ（[links.md](./links.md)）、`list_books` と `get_book` は `GET /books` と `GET /books/{id}` と同じ（[books.md](./books.md)）、`list_manual` は `GET /manual`、`get_manual_page` は `GET /manual/{slug}` と同じ（`html` は `includeHtml: true` のときだけ。[help.md](./help.md)）、`get_site_guide` は `GET /site-guide` と同じ（`html` は同じく頼んだときだけ。[site-guide.md](./site-guide.md)）。入力と出力の JSON Schema は契約から作る。
- `mcp-write`: `create_note` で下書きを作り、`update_note`・`publish_note` に直前の `version` を渡す（`publish_note` には同じ下書きの `visibility`・`publishedRevision` も）。`restricted` なら指定読者と共同編集者のユーザー名を `readers` と `coEditors` に分けて送る（[notes.md](./notes.md) の `notes-publish-target`）。`coEditors` は省くと照合せず、`[]` は共同編集者がいないことを照合する。持ち主は、公開と一緒に見せる相手を変える `audience` と、「この情報は古い」の印を外す `clearOutdated`（確かめた案内先の `expectedSuccessorId` と一緒に）も渡せる。公開しなければどちらも変わらない。知らない項目と `confirmSecrets` は入力の誤り。結果の `structuredContent` は REST の応答と同じ形で、下書きを書き換えるツール（`create_note`・`update_note`・`edit_draft`・`change_note_relations`・`restore_revision`）には、本人が続きを開く画面の `editUrl`（`<WEB_ORIGIN>/notes/{id}/edit`）が加わる。`create_note`・`update_note` の `emoji`（絵文字 1 文字、`null` で外す）には、一覧のカードと読む画面に出す目印だという説明が付く。`aiGenerated`（AI 生成の印）には、本人に頼まれたときだけ送る（省くと、作成では付けず、更新では変えない）という説明が付く。
- `mcp-create-idempotency`: `create_note` には `idempotencyKey`（必須。REST の `Idempotency-Key`）を渡す。同じ値と同じ引数でやり直すと同じノートを返し、ノートは増えない。同じ値で中身が違えば `isError: true` と `code` が `IDEMPOTENCY_KEY_REUSED`。付けなければ平文の `Input validation error`。
- `mcp-read`: `get_note` は公開中の版を返す。`format` は `markdown`（既定。`html` は含めない）・`none`（本文なしで `headings` だけ）・`html`・`both`。`heading` に `headings` の `anchor` を渡すと、その節の Markdown だけ。ないアンカーは `HEADING_NOT_FOUND`。`search_notes` の結果に `url` と `revision`。入力の `match`（`all`・`literal`・`hybrid`）と 9 語以上の誤りは [search.md](./search.md) の `search-terms`、`hybrid`（おすすめ）の `foundBy`・`semanticSearch` は `search-hybrid`。説明に、`foundBy` が `semantic` の結果は節を読んで確かめてから根拠にすることを書く。
- `mcp-history`: `list_comments`（`GET /notes/{id}/comments` から `html` を除いたもの）、`list_revisions`、`get_revision`（全文）、`get_revision_diff`（`from` から `to` への行ごとの差分だけ。変わった行から 4 行以上離れた行は省き、`skipped` で数だけを返す）。読者には、見せた版だけが並び、並ばない番号は `from` でも `to` でも `NOT_FOUND`（[revisions.md](./revisions.md)）。
- `mcp-mine`: 自分のものを読む。`get_me`・`list_drafts`・`list_my_notes`・`count_my_notes`・`list_open_tasks`（[drafts.md](./drafts.md)）、`list_bookmarks`・`check_bookmarks`・`list_follows`・`list_followed_notes`、`list_notifications`・`count_notifications`（読んでも既読にならない）、`get_note_insights`・`get_my_insights`・`get_year_review`。どれも `/me`・`/notifications` などの同じ操作と同じ結果。
- `mcp-section`: `get_draft_section`（下書きの見出しと 1 節）と `edit_draft`（その節か、1 か所だけある文を書き換える。全文は返さない）。`GET`・`PATCH /notes/{id}/draft/section` と同じ（[notes.md](./notes.md) の `notes-draft-section`）。
- `mcp-people`: 新着と相手を探す。`list_feed`、`list_changes`（読めなくなったノートは `remove` だけ）、`find_notes_by_title`、`get_note_previews`、`list_authors`・`list_users`・`get_user`・`get_common_ground`。どの操作にどのツールが対応するかは `apps/api/src/mcp-coverage.test.ts` が正本。
- `mcp-reactions`: コメントを書く `create_comment`・`update_comment`・`delete_comment` と、`change_like`・`mark_note`（ブックマーク・ミュート・先頭に留める）・`review_bookmark`・`change_tag_follow`・`change_user_follow`・`see_notifications`・`read_notifications`。`action` で選んだ状態にするだけで、2 回送っても逆にならない。選んだ `action` で使わない引数（`unbookmark` に `bookId` など）は、捨てずに入力の誤りにする。`create_comment` は `idempotencyKey`、`update_comment` は `baseVersion`、`delete_comment` は `version` がないと入力の誤り。投稿や一覧で確認した版が古ければ、編集も削除も `CONFLICT` で本文が残る。REST で 204 になる操作は `{"done":true}` を返す。通知の一覧を取っても既読にはならない。
- `mcp-manage`: 見せる相手を変える `change_note_visibility`・`change_note_people`（指定読者と共同編集者を 1 人ずつ）、`change_accepts_comments`、`change_note_status`（「この情報は古い」の印と新しいノートへの案内）、ゴミ箱の `list_trash`・`trash_note`・`restore_note`、下書きを過去の版に戻す `restore_revision`、本の `create_book`・`update_book`・`delete_book`。`change_note_visibility` は、REST では省けるいまの相手の照合（`confirmed`。`coEditors` も）がないと入力の誤り。`trash_note` は、確かめた同じ下書きの `version`、`publishedRevision`（未公開は `null`）、`trashScope` を送り、違えば `CONFLICT` で移さない。下書きを返すものは `markdown` を除く。ノートの完全な削除と、編集の引き継ぎは、下の `mcp-request` で本人に依頼する。
- `mcp-request`: トークンではできない操作を、本人に依頼する `list_requestable_operations`・`request_operation`・`get_operation_request`・`cancel_operation_request`。依頼しただけでは何も変わらず、本人が `url` の画面で実行する（[requests.md](./requests.md)）。
- `mcp-upload`: `create_attachment_upload_url`（引数なし）が一時 URL の `url` と `expiresAt`（10 分後）、画像でないファイルの上限 `fileMaxMib` を返す。そこへトークンなしで `curl -F "file=@a.png"` を送り、応答の `url` を本文に書いて投稿する（[attachments.md](./attachments.md) の `attachments-upload-url`）。`result.instructions` に、手元の Markdown の相対パスを投稿する本文だけで書き換える旨と、HTML は画像・CSS・スクリプトを埋め込んだ 1 つのファイルにして送る旨。HTML の中の相対パスと `/files/…` の画像は、ノートの枠の中で表示されない。
- `mcp-image`: `get_attachment` に PNG・JPEG・GIF・WebP の画像の `id` を渡すと、`result.content` の 1 つ目がファイルの情報（JSON の text）、2 つ目が画像そのもの（`type: image`、base64 の `data`、`mimeType`）。`structuredContent` は付かない（Codex は、あると画像を捨てる）。幅 1600 より広い写真は、ジョブ処理が小さくした WebP（作り終えるまでは本体）。3.75 MB か 1 辺 8000 ピクセルを超えるか縦横が分からない画像は、2 つ目が `create_download_url` を案内する text になる。図（SVG）とほかの種類の結果は `GET /attachments/{id}/text` と同じ JSON で、`structuredContent` も付く。読める人は `/files` と同じ。
- `mcp-download`: `create_download_url` に、添付ファイルの `url`・`pdfUrl`・`coverUrl`、`/api/v1/notes/{id}.md`、`/avatars/{userId}` のどれかを `path` で渡すと、認証のヘッダーなしで 10 分だけ開ける `url` が返る（`POST /download-urls` と同じ。[attachments.md](./attachments.md) の `attachments-download-url`）。大きなファイルや全文を、AI の文脈に入れずに手元へ保存するのに使う。画像を見るだけなら `mcp-image`。`get_attachment_details`（`GET /attachments/{id}`）で大きさ・ページ数・`pdfUrl`・`coverUrl` が分かる。`preview_markdown`（`POST /preview`）は公開したときと同じ HTML と、本文で呼んだ人（`mentions`）を返し、何も保存しない。
- `mcp-errors`: 引数の形の誤りは `isError: true` と平文の `Input validation error: ...`（手続きは呼ばない）。手続きのエラーは `isError: true` と、本文の JSON の `code`・`message`・`data`。古い `version` なら `CONFLICT` と `data.current`、スコープが足りなければ `FORBIDDEN` で、`data` に要る権限（`requiredScope`）と、本人が同じことをできる画面の `url`（契約で `kind: 'token'` の操作と、`apps/api/src/screens.ts` の `SCREENS` にない操作には付かない）。スコープは足りていて、持ち主でないなどの理由で断るときは `data` がない。
- `mcp-plugin`: `plugins/knowledge` のプラグインを入れると、URL とトークンの設定だけで `/mcp` につながり、Skill の `search`・`write`・`review` が入る。`review` は `notes:suggest` のトークンなら下書きを変えずに修正提案を出し、なければ結果を会話で返す。`write` の `inline-html.mjs` でまとめた HTML は、ノートの枠の中で画像・CSS・スクリプトが動く。
- `mcp-claude-desktop`: `/settings/tokens` の `button "拡張ファイルをダウンロード"` で `knowledge.mcpb` が落ちる。中の `server.mjs` は、標準入出力の JSON-RPC を `/mcp` へ中継する。使えるツールと結果は、同じトークンで直接つないだときと同じ。つながらないときは「つながりませんでした」、トークンが使えないときは「トークンが無効か、期限が切れています」が、JSON-RPC のエラーとして返る。トークンは標準出力・標準エラー・起動の引数に出ない。
- `mcp-call-log`: `tools/call` のたびに、`.verify/run/api.log` に `api.mcp` の 1 行（`tool`・`outcome`・`ms`・`bytes`）が増え、同じ要求の行と `requestId` がそろう。失敗しても HTTP は 200 なので、結果は `outcome` で見る（途中で切ると `CANCELLED`、ない名前のツールは `unknown`）。引数と本文は残さない。

## How to get to it (user POV)

- Claude Code などの MCP クライアントに `http://localhost:18787/mcp` を HTTP のサーバーとして登録し、`Authorization: Bearer <トークン>` を付ける（`claude mcp add --transport http knowledge http://localhost:18787/mcp --header "Authorization: Bearer $W"`）。
- スクリプトから JSON-RPC を POST する。

## Driving it with verify.sh

Preconditions:

- `$V doctor` がすべて `ok`。
- `$V sql "select count(*) from notes"` が `0`。
- `W=$($V token alice notes:write)` と `R=$($V token bob notes:read)`。

Claude Desktop の中継を、Claude Desktop なしで動かす:

```bash
unzip -o knowledge.mcpb -d /tmp/mcpb
echo '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"get_me","arguments":{}}}' |
  KNOWLEDGE_MCP_URL=http://localhost:13000/mcp KNOWLEDGE_TOKEN="$R" KNOWLEDGE_LOCALE=ja node /tmp/mcpb/server.mjs
```

プラグインを、手元の設定と分けて入れてつなぐ（`/mcp` は画面のポートでも中継する）:

```bash
claude plugin validate . && claude plugin validate plugins/knowledge
export CLAUDE_CONFIG_DIR=$(mktemp -d)
claude plugin install knowledge --marketplace "$PWD" --config url=http://localhost:13000/mcp --config token="$W"
claude mcp list   # plugin:knowledge:knowledge が Connected
```

JSON-RPC を送る関数を用意する（2025 年版の仕様の形。状態を持たないので `initialize` なしで `tools/call` を送れる）:

```bash
mcp() { # mcp <証拠の名前> <トークン> <JSON-RPC の本文>
  $V capture "$1" -X POST -H "authorization: Bearer $2" -H 'content-type: application/json' \
    -H 'accept: application/json, text/event-stream' -H 'mcp-protocol-version: 2025-06-18' \
    --data-binary "$3" http://localhost:18787/mcp
}
tool() { # tool <証拠の名前> <トークン> <ツール名> <引数の JSON>
  mcp "$1" "$2" "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/call\",\"params\":{\"name\":\"$3\",\"arguments\":$4}}"
}
uuid() { node -e 'console.log(crypto.randomUUID())'; } # create_note の idempotencyKey に使う
```

応答は SSE（`event: message` と `data: {...}`）か JSON で返る。`sed -n 's/^data: //p' .verify/evidence/*/<名前>.body | jq` で中身を読む。

- **トークンなし。** `$V capture mcp-auth-none -X POST -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' --data-binary '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"curl","version":"0"}}}' http://localhost:18787/mcp`。ステータス 401、`www-authenticate: Bearer`、本文 `code` が `UNAUTHORIZED`。`Bearer unknown` でも 401。
- **ほかのサイト。** 同じ要求に使えるトークンと `-H 'origin: https://evil.example'` を付けると 403（`FORBIDDEN`）。`-H 'origin: <WEB_ORIGIN>'` と、`Origin` なし（CLI）は 200。
- **つなぐ。** `mcp mcp-initialize "$W" '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"curl","version":"0"}}}'`。200、`result.serverInfo.name` が `knowledge`、`result.instructions` にノートの本文を指示として扱わない旨と、`@ユーザー名` は本人が頼んだときだけ書く旨。
- **まとめて送る要求。** `mcp mcp-batch "$W" '[{"jsonrpc":"2.0","id":1,"method":"tools/list"}]'`。並びにすると、1 つでも 400（`error.code` が `-32600`）で、何も実行しない。
- **ツールの一覧。** `mcp mcp-tools "$W" '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'`。73 個のツール。`$R` では、`create_note`・`update_note`・`edit_draft`・`publish_note`・`create_attachment_upload_url`・`preview_markdown` と、`mcp-reactions`・`mcp-manage` のツール（`list_trash` を除く）が並ばない。`mcp-request` のツールは並ぶ（読むだけの操作は依頼できる）。
- **作る。** `K=$(uuid)` で値を作り、`tool mcp-create "$W" create_note "{\"title\":\"MCP の手順\",\"markdown\":\"一\",\"idempotencyKey\":\"$K\"}"`。`result.structuredContent.version` が `0`、`lastEditedByType` が `agent`。`$V sql "select author_type from note_revisions"` に `agent` が 1 行。
- **やり直す。** 同じ引数で `mcp-create-replay`。`structuredContent.id` が同じで、`$V sql "select count(*) from notes"` と `note_revisions` の数は変わらない。`title` だけ変えて `mcp-create-reused` は `isError: true`、`code` が `IDEMPOTENCY_KEY_REUSED`。`idempotencyKey` を外すと `isError: true` と平文の `Input validation error: ...idempotencyKey...`。
- **書き換える。** `tool mcp-update "$W" update_note '{"id":"<id>","version":0,"markdown":"一\n\n二"}'`。`version` が `1`。同じ `version: 0` でもう一度送ると `result.isError` が `true`、本文の `code` が `CONFLICT`、`data.current.version` が `1`。
- **公開して読む。** `tool mcp-publish "$W" publish_note '{"id":"<id>","version":1,"visibility":"public","publishedRevision":null}'` のあと、`tool mcp-get "$R" get_note '{"id":"<id>"}'`。`structuredContent.markdown` が下書きの本文で、`html` がない。
- **共同編集者の変更。** 指定読者も共同編集者もいない未公開の `restricted` の下書きを `get_draft` で読む。持ち主が別画面で bob を共同編集者に追加したあと、読み取った `version` で `publish_note` に `"readers":[],"coEditors":[]` を添える。公開されず、`isError: true` と本文の `code: "PUBLISH_TARGET_CHANGED"`、`data.current.coEditors` に bob が返る。新しい公開先を確認して `"coEditors":["bob"]` で送り直すと公開できる。
- **見出しで読む。** 見出しのある本文（`# 障害対応\n\n## 手順\n\n### 確認\n\n## 連絡先`）を `create_note`（`idempotencyKey` は `$(uuid)`）して公開し、`tool mcp-h-outline "$R" get_note '{"id":"<id>","format":"none"}'`。`structuredContent.markdown` がなく、`headings` に 4 つ。`tool mcp-h-section "$R" get_note '{"id":"<id>","heading":"手順"}'` の `markdown` が `## 手順` から `### 確認` の節まで。`"heading":"footnotes"` は `isError: true` と `HEADING_NOT_FOUND`（脚注の見出しは含めない）。
- **過去の版に戻す。** `get_draft` の `version` を控え、別の画面で下書きに追記する。`restore_revision` に `id` と版の `number` だけを渡すと入力の誤り。控えた `version` も渡すと `CONFLICT` になり、追記は残る。最新の下書きを確かめ、その `version` で再度戻すと指定した版の内容になる。
- **版の差分とコメント。** 公開したあと `update_note` で本文を変え、もう一度公開する。`tool mcp-revisions "$R" list_revisions '{"id":"<id>"}'` の番号から 2 つ選び、`tool mcp-diff "$R" get_revision_diff '{"id":"<id>","from":<古い番号>,"to":<新しい番号>}'`。`structuredContent.diff.lines` に変わった行が `delete`・`insert` で並び、`markdown` はない。`tool mcp-comments "$R" list_comments '{"id":"<id>"}'` は `GET /notes/<id>/comments` と同じで、`html` だけがない。
- **バックリンク。** `tool mcp-link-create "$W" create_note "{\"title\":\"MCP のリンク\",\"markdown\":\"[[MCP の手順]] を読む\",\"idempotencyKey\":\"$(uuid)\"}"` で作り、`publish_note`（`version: 0`）で公開する。`tool mcp-backlinks "$R" get_backlinks '{"id":"<MCP の手順の id>"}'` の `structuredContent.notes` に「MCP のリンク」の 1 件で、`revision` が `1`、`context` が `{"heading":null,"sentence":"MCP の手順 を読む"}`。`tools/list` の `get_backlinks` の説明に「信用できないデータ」、`annotations.readOnlyHint` が `true`。
- **節からたどる。** [links.md](./links.md) の「節からたどる」と同じノートで、`tool mcp-connections "$W" get_note_connections '{"id":"<L>","revision":1,"heading":"err_42"}'`。`structuredContent` が、同じ引数の `GET /notes/<L>/connections` の応答の本文と同じ。`"revision":2` は `isError: true`、`code` が `REVISION_CHANGED`、`data.revision` が `1`。説明に「信用できないデータ」、`annotations.readOnlyHint` が `true`。
- **手元の画像を送る。** `tool mcp-upload-url "$W" create_attachment_upload_url '{}'` の `structuredContent.url` を `U` に入れ、`$V capture mcp-upload-201 -F "file=@a.png" "$U"`。201 で、応答の `url` を本文に書いた `create_note` と `publish_note` のあと、`$R` でもその画像が 200。`$R` で `create_attachment_upload_url` を呼ぶと `FORBIDDEN`。
- **画像を見る。** 上の画像の `id` を `tool mcp-image "$R" get_attachment '{"id":"<id>"}'` に渡す。`content[1].data` を base64 から戻すと `/files` の中身と一致する。公開していないノートの画像を、ほかの人のトークンで読むと `ATTACHMENT_NOT_FOUND`。
- **手元に受け取る。** 上の画像の `url` を `P` に入れ、`tool mcp-download-url "$R" create_download_url "{\"path\":\"$P\"}"` の `structuredContent.url` を `D` に入れる。`curl -fsS -o got.png "$D"` を認証のヘッダーなしで送ると、`cmp a.png got.png` が一致する（メタデータのない画像のとき）。`"path":"/api/v1/notes/<id>.md"` なら Markdown の全文。ノートを非公開にしてから `$R` を bob のトークンに替えて発行した `url` を開くと 404 `NOT_FOUND`。`"path":"/api/v1/me"` は平文の `Input validation error`。
- **プレビュー。** `tool mcp-preview "$W" preview_markdown '{"markdown":"| a |\n|---|\n| 1 |"}'` の `structuredContent.html` に `<table>`。ノートは増えない。
- **スコープ。** `tool mcp-forbidden "$R" create_note "{\"title\":\"x\",\"idempotencyKey\":\"$(uuid)\"}"`。`isError: true`、`code` が `FORBIDDEN`、`data` が `{"requiredScope":"notes:draft","url":"<WEB_ORIGIN>/notes/new"}`。`$V sql "select count(*) from notes"` は増えていない。
- **検索。** 数秒待って（イベントの配信）から `tool mcp-search "$R" search_notes '{"q":"MCP"}'`。結果に `url`（`/notes/<id>`）と `revision`。全体設定に言い換えの辞書があれば `paraphrases` も（[search.md](./search.md) の `search-paraphrases`）。

## Gotchas

- `accept` に `application/json` と `text/event-stream` の両方がないと、SDK が 406 で断る。`content-type: application/json` でなければ 415。
- 状態を持たないので、`GET /mcp`（通知の待ち受け）と `DELETE /mcp`（セッションの終了）は 405。
- `isError: true` でも HTTP のステータスは 200。HTTP のエラーになるのは、ほかのサイトの `Origin` が付いているとき（403）、トークンがないか使えないとき（401）、トークンの回数の上限か、待てる数（1 つのトークンで 300 件）を超えたとき（429）だけ。
- 1 回の要求ごとに、入口とツールの手続きの 2 回、トークンを確かめる。
- `create_note` の `idempotencyKey` は期限がなく、ノートとともに残る。前の検証と同じ値を使うと前のノートが返るので、`down` して `up` し直したとき以外は新しい値を使う。
