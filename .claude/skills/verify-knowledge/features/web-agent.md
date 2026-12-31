# 画面の WebMCP（ブラウザーのエージェント）

画面の部品を、ブラウザーに組み込まれた AI エージェントへ WebMCP のツール（`snapshot`・`act`・`query`）として出す。レイアウトの `AgentTools` が画面全体で一度だけ `registerTools` を呼び、トークンの画面（`/settings/tokens`）と、依頼を確かめる画面（`/requests/<ID>`）では登録を解く。他人に見えるものを変える操作には `data-agent-confirm` が付いていて、エージェントが押すと「AI エージェントの操作を許可しますか？」のダイアログで人に聞く。書く画面の本文（CodeMirror）は `agent-text` の部品で包み、`setValue`・`append` を出す。WebMCP のないブラウザーでは何もしない。

## Sub-features

- `web-agent-snapshot`: 書く画面の `snapshot` に `dialog 公開設定へ`（公開したあとは `変更を確認`。`press` で確認を開く）、`input タイトル`、`agent-text 本文`（値と `setValue`・`append`）。持ち主には `dialog 公開範囲`（開いて `radio` を選ぶと `button 変更を反映` が出る）と、本文の下の `button ゴミ箱に移す` も出る。読む画面には `textarea コメント`・`button コメントする`（`button` に `confirm`）。
- `web-agent-edit`: `act` で題の `setValue` と本文の `append` を送ると、画面の題とエディターが変わり、自動保存で `notes.title`・`notes.body` に入る。
- `web-agent-publish-allowed`: `公開設定へ` の `press` で公開の確認が開き（結果の `open` に `dialog 公開設定` と、選択肢 `公開`・`指定した人だけ`・`非公開`、ボタン・`キャンセル`・`全員に公開`）、`全員に公開` の `press` で許可のダイアログ（「下書きの内容を公開し、全員に見せる」）が出て、人が「許可する」を押すと公開される（`notes.published_revision_id` の版の題と本文が新しいもの）。確認を開いている間は、確認の後ろの部品（`題` など）への `act` は「… is behind 公開設定 (cN), which is open.」で断られる。
- `web-agent-trash-refused`: `ゴミ箱に移す` の `press` でダイアログが出て、人が「許可しない」を押すと `The person said no to "このノートをゴミ箱に移し、ほかの人から見えなくする".` で、`notes.deleted_at` は空のまま。
- `web-agent-while-asking`: ダイアログが開いている間、`snapshot` にダイアログのボタンは出ず（`data-agent-hidden`）、ページの部品は `disabled`。`許可する` を押す `act` は人が答えるまで返らない。
- `web-agent-tokens`: 画面の中の遷移で `/settings/tokens` に入るとツールが 0 個になり、出ると 3 つに戻る。`/settings/tokens` を直に開いても 0 個。
- `web-agent-back-to-tokens`: 確認を待つ `act`（ゴミ箱に移す、トークンの名前を入れる、発行する）の途中で、ブラウザーの「戻る」で画面の中の遷移で `/settings/tokens` に戻ると、ダイアログが閉じて `act` は「エージェントに出さない画面へ移ったため、人に聞くのをやめ、この手順を動かさなかった。」で止まり、残りの手順は動かない。結果の `appeared` にトークンの画面の部品は出ず（`data-agent-hidden`）、`api_tokens` は増えない。
- `web-agent-held-tool`: 登録を解く前に手にした `act` で、トークンの画面に入ってから確認の印のない手順（名前を入れる、発行する）を送ると、`"名前" isn't available to agents here.` で断られ（`data-agent-hidden`）、名前の欄は空のまま。その奥の守り（`registerTools` の `allow` が手順ごとにパスを見る）は、トークンの画面の `main` から `data-agent-hidden` を一時的に外して同じ台本を動かすと `The app refused setValue on …` で断ることで確かめる（2026-11-29 に確かめた。外したまま commit しない）。

## How to get to it (user POV)

- WebMCP（`document.modelContext.registerTool`）を備えたブラウザーで、ログインして画面を開く。ブラウザーのエージェントが `snapshot`・`act`・`query` を使える。
- 2026-11 時点で Chromium 158 は WebMCP を持たない。確かめるときは `scripts/webmcp.mjs` がページに最小の `registerTool` を差し込んで、ブラウザーの代わりをする。

## Driving it with verify.sh

Preconditions:

- `$V doctor` がすべて `ok`。
- `W=$($V token alice notes:write)` で、alice の下書きのノートを作る: `$V capture web-agent-note -X POST -H "authorization: Bearer $W" -H 'content-type: application/json' -H 'idempotency-key: web-agent' -d '{"title":"WebMCP の確かめ","markdown":"# 手順\n\n最初の行\n"}' http://localhost:18787/api/v1/notes`。

- **決まった手順で呼ぶ。** `node .claude/skills/verify-knowledge/scripts/webmcp.mjs http://localhost:13000 <id> <証拠の置き場>/web-agent`。alice でログインし、上の小機能を順に呼んで（`appeared` の名前は `appearedLabels` に、名前の欄は `nameField` に残す）、各呼び出しの入力と結果（`NN-<名前>.json`）とその直後の画面（`.png`）、確認のダイアログの画面（`confirm-allow.png`・`confirm-refuse.png`）、人の役の答え（`webmcp.log`）、コンソールのエラー（`console-errors.json`、0 件のはず）を残す。人の役は「公開中の版」を含む確認だけ許可する。
- **副作用。** `$V sql "select n.title, n.body, n.deleted_at, r.number, r.title as published_title from notes n left join note_revisions r on r.id = n.published_revision_id where n.id='<id>'"`。題と本文が書き換わり、公開中の版の題が同じで、`deleted_at` は空。`$V sql "select count(*) from api_tokens"` は台本の前後で変わらない。
- **本物のエージェントで。** MCP の SDK（`@modelcontextprotocol/sdk`）で、ページのツールをそのまま MCP のツールとして見せる橋を作り、`claude -p --mcp-config` から使わせる。

## Gotchas

- ツールの登録は部品が描かれる前に済むので、ページを開いた直後の `snapshot` は空のことがある。目当ての部品が出るまで `snapshot` を呼び直す。
- 人に聞くのは `createAgent` の `allow`。`registerTools` の `allow` で断ると誤りは `The app refused press on <ref>.` だけで、断ったのが人だとは書かれない（トークンの画面に入ってからの手順はこちらで断る）。確認を待つ間にトークンの画面へ移ってダイアログを閉じたときは、人の答えではないので「トークンの画面へ移ったため…」の誤りを投げる。
- 読む画面のノートの本文は WebMCP のツールに出ない（出るのは操作できる部品だけ）。ブラウザーのエージェントはページそのものを読む。
- 画面からのエージェントの操作は人のセッションで届くので、版の `author_type` は `human` になる。
