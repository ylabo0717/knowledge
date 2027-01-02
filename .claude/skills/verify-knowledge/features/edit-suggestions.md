# 下書きへの修正提案

書き手の AI（`notes:suggest` のトークン）が、下書きを変えずに「この文をこう直す」か「ほかのノートとこの関係を付ける」を 1 件ずつ預ける。公開中の版を読んだ人も、「この文をこう直す」を預けられる。下書きに入れるか、見送るかは、書き手（持ち主と共同編集者）がログインして 1 件ずつ決める。入れると、その 1 か所か、その関係だけが下書きで変わり、公開はされない。画面では、本文の修正は編集画面の「修正提案」、関係は「関係の提案」で決める。

## Sub-features

- `edit-suggestions-create`: `POST /notes/{id}/edit-suggestions` に `If-Match` と `{"original","replacement","reason"}`（省けるのは `heading`・`category`・`priority`・`evidence`）。201 で `status` が `open`。下書きの `version`・`updatedAt` は変わらない。`notes:suggest` のないトークンと、画面のログインは 403。`If-Match` がなければ 428、古ければ 409 `CONFLICT`。
- `edit-suggestions-refused`: 直せない所と、直すと文でなくなる案は 422。見出し・表・コード・リンク・装飾の中は `ORIGINAL_NOT_PLAIN`、リンクや `@ユーザー名` などを作る文は `REPLACEMENT_NOT_PLAIN`、2 か所にある文は `TEXT_NOT_UNIQUE`、ない文は `TEXT_NOT_FOUND`。改行・同じ文・空白だけは 400。
- `edit-suggestions-again`: 同じトークンが同じ案を送り直すと、同じ `id` が返り、行は増えない。見送られた案も `status` が `declined` のまま返る。取り下げた案だけは、また出せる。
- `edit-suggestions-list`: `GET /notes/{id}/edit-suggestions`。ログインした書き手にはすべて、トークンにはそのトークンが出したものだけ。`state` は、いまの下書きで直す所が決まれば `ready` で、`at` にその位置が付く。決まらなければ `needs_review`。閉じた案は `?status=all` のときだけ。
- `edit-suggestions-apply`: `POST …/{suggestionId}/apply`（ログインだけ。`If-Match` と `{}`）。`{"suggestion","draft"}` を返し、`draft.version` が 1 つ進む。送り直しても書き直さない。段落が変わっていれば 409 `SUGGESTION_OUTDATED`、ほかの人の編集中は 409 `NOTE_BEING_EDITED` で、どちらも下書きは変わらない。
- `edit-suggestions-close`: `POST …/close`（ログインだけ。`{"outcome":"declined"}` か `"handled"`。見送るときだけ、500 文字までの `reply` を付けられる）と `POST …/withdraw`（出したトークンだけ）。違う閉じ方か違う返事で送り直すと 409 `SUGGESTION_CLOSED`。
- `edit-suggestions-hidden`: 下書きを読めない人（読者・管理者・外された共同編集者）には、ノートが公開でも 404。コメント・検索・フィード・変更の一覧・通知のどれにも出ない（読者が送った案の結果だけは、その読者の通知に出る。[notifications.md](./notifications.md) の `notifications-suggestion`）。
- `edit-suggestions-relation`: `POST /notes/{id}/relation-suggestions` に、`PATCH /notes/{id}/draft/relations` の `add` の 1 件と同じ形に `reason` を足して送る（[links.md](./links.md) の `typed-relations`）。付けられない関係は 422 `RELATION_REFUSED` で `reason` を返す。一覧・反映・見送り・取り下げは修正提案と同じ口で、`content.kind` が `relation`。一覧の `relation` は、相手のノートと、反映できない理由（`problem`）。反映すると下書きの関係が 1 つ増え、本文は変わらない。公開するまで `connections` には出ない。相手のノートを読めなくなった人には、その案を一覧に出さず、反映・見送り・取り下げも 404。
- `edit-suggestions-mcp`: `create_suggestion`・`create_relation_suggestion`・`list_suggestions`・`withdraw_suggestion`。入れる操作と見送る操作は、ツールにも、本人への依頼（[requests.md](./requests.md)）にもない。
- `reader-suggestions-create`: `POST /notes/{id}/reader-suggestions`（ログインだけ）に `{"exact","prefix","suffix","revision","replacement","reason"}`（省けるのは `reason`）。`exact` は画面で選んだ文、`prefix`・`suffix` はそのすぐ前とすぐ後に表示される文字（32 文字まで。空にするのは本文の先頭と末尾だけ）、`revision` は読んだ公開中の版の番号。201 で `status` が `open`。新しい版が公開されていれば 409 `REVISION_CHANGED`、前後の文字でも 1 か所に決まらなければ 422 `TEXT_NOT_UNIQUE`、自分のノートと、コメントを受け付けないノート（`COMMENTS_CLOSED`）は 403。まだ決めていない案は、1 つのノートに 1 人 10 件まで。
- `reader-suggestions-sent`: `GET /notes/{id}/reader-suggestions` は、自分が送った案と結果だけを返し、下書きのことは返さない。`POST …/{suggestionId}/withdraw`（`{}`）で取り下げる。
- `reader-suggestions-decide`: 書き手は、AI の案と同じ一覧・反映・見送りで決める。読者として送ってから共同編集者か持ち主になった人は、自分の案を決められない（一覧の `own` が `true`、`apply`・`close` は 403）。`POST …/reader-suggestions/{suggestionId}/withdraw` で取り下げられる。ノートを非公開にしている間は `needs_review` になり、反映は 409 `NOTE_IS_PRIVATE`。
- `web-suggest-edit`: コメントを受け付けるノートを、持ち主のほかの人が読む画面で開き、1 つの段落かリストの項目の中の、装飾やリンクのない文を選ぶと、`button "コメント"` の右に `button "修正を提案"`。見出し・表・コード・リンク・装飾や段落をまたぐ文・非公開のノート・自分のノート・管理者としてだけ読める「指定した人だけ」のノートでは出ない。押すと `dialog "修正を提案"` に、選んだ文（前後は薄い字）・`textbox "修正後"`（選んだ文が入っている。Enter と貼り付けた改行では行が変わらない）・`textbox "理由（任意）"`・だれに届くか。`button "修正提案を送る"` は、変えていないか空か 1,000 文字を超えると押せない。送ると `status`「修正提案を送りました。…」。閉じるとフォーカスは選んだ文の段落へ。送らずに閉じたか断られたものは残り、同じ所の同じ文を選び直すと続きを書ける（別の所の同じ文には入らない）。取り下げていない同じ案を前に送っていれば「同じ修正をすでに提案しています。…」。開いている間に公開し直されていたら「ノートが更新されたため、送っていません。…」が出て後ろの本文が最新になり、もう一度押すと最新の版へ送る。
- `web-sent-suggestions`: 1 件でも送ると、題の下の操作の並びに `button "送った修正提案"`（幅 640px 未満では「その他の操作」を開くと出る）。押すと `dialog "送った修正提案"` に、送った日時・修正の前後・理由が 1 件ずつ並び、決められていない案は「確認待ち」の印と `button "取り下げる"`（読み上げる名前には「：<直す文>」が続く）、ほかは結果（「下書きに反映されました」「見送られました」「対応済みになりました」「取り下げました」）。見送られた案に返事があれば「返事：…」。開くたびに読み直す。取り下げる前に書き手が決めていたら、その結果に替わる。コメントを受け付けなくなったあとも見られる。
- `web-edit-suggestions`: 編集画面（`/notes/<id>/edit`）のタグの欄の横に、決めていない案があるときだけ `button "修正提案（2 件）"`（数字は決めていない案の数）。押すと `dialog "修正提案"` に、節の見出し・分類・優先度・修正の前後・理由・提案元（「<トークンの名前> 経由」か、読者の名前。無効なら「利用を終了したユーザー」）・根拠が 1 件ずつ並ぶ。`button "下書きに反映"`・`button "見送る"`・`button "対応済みにする"`（読み上げる名前には、どの案かが分かるよう「：<直す文>」が続く）。段落が変わった案は「要確認」の印が付き、反映の代わりに `button "修正案をコピー"`。読者の案で「見送る」を押すと `textbox "提案した人への返事（任意）"` が開いてフォーカスが移り、もう一度 `button "見送る"` を押すと返事と一緒に見送る。`button "キャンセル"` で操作に戻る。AI の案は 1 回で見送る。書いている間に取り下げられたか、ほかの人が決めていたら、その結果と「…返事は送っていません。」。ノートを非公開にしている間の読者の案には、反映できないわけが出る。自分が読者のときに送った案には `button "取り下げる"` だけが出て、押すと「取り下げました」に替わる。決めると操作の代わりに結果が出て、件数が減る。閉じて開き直すと、決めたものは並ばない。反映は編集画面の「元に戻す」（Ctrl+Z）で戻せる。ほかのアプリから戻ると（`window` の `focus`）読み直す。開いている間にほかの画面か AI が下書きを書いていたら、ダイアログを開いたときに本文もいまの下書きに合わせ、提案を反映できる。反映が届かないまま通信が切れたら、直した本文をふつうの保存で送り直す。その提案は「要確認」で残り、「対応済みにする」で閉じる。関係の提案は並ばず、件数にも入らない。編集画面から頼んだレビュー（[reviews.md](./reviews.md)）の指摘のうち、文字だけの置き換えにできないものも同じ所に並び、件数に入る。「指摘」として、指している文・書き直した文（あれば `button "修正案をコピー"`）・理由を見せ、操作は「見送る」と「対応済みにする」だけ。
- `web-suggestions-count`: 編集できる人の読む画面（一度も公開していないノートも）では、決めていない本文の修正提案があるときだけ、「編集する」（共同編集者が開いた、一度も公開していないノートでは「編集に参加」）の隣に `link "修正提案（1 件）"`。幅 640px 未満でも「その他の操作」にたたまない。数は編集画面のボタンと同じ。押すと編集画面へ移る。数は `GET /notes/{id}/draft` の `openSuggestions` で、下書きの本文は変換しない。
- `web-relation-suggestions`: 同じ所に、決めていない関係の提案があるときだけ `button "関係の提案（1 件）"`。押すと `dialog "関係の提案"` に、関係（「「<相手の題>」の例外：<条件>」など）・両方のノートの根拠の文・`link "相手のノートを開く"`（別のタブ。根拠の節へ移る）・理由・提案元が 1 件ずつ並ぶ。操作は `button "採用する"` と `button "見送る"` だけ。採用すると本文は変わらず、「ほかのノートとの関係」の件数が増え、公開すると読者に見える。いまの下書きに付けられない案は「要確認」の印とわけが出て、「採用する」は出ない。採用を送って応答だけが届かず、付いたかを確かめられないときは、「関係の提案を採用できたか確認できませんでした。」が出て、消すまで残る。本文の修正と同じ所（読み直し・下書きに合わせる・断られたとき）は `web-edit-suggestions` と同じに振る舞う。

## How to get to it (user POV)

- 出す: MCP の上の 4 つのツール（[mcp.md](./mcp.md)）か、`notes:suggest` の Bearer トークンで REST。
- 読者が出す: 読む画面で本文の文を選び、「修正を提案」。結果は題の下の「送った修正提案」。
- 決める: 編集画面の「修正提案（N 件）」・「関係の提案（N 件）」か、ログインのセッションの Cookie で REST。

## Driving it with verify.sh

Preconditions:

- `$V doctor` がすべて `ok`。
- `S=$($V token alice notes:suggest)`、`R=$($V token bob notes:suggest)`。`tool` の関数は [mcp.md](./mcp.md) のもの。
- `SA=$($V login alice)`。`C="cookie: __Host-knowledge-session=$SA"`、`J='content-type: application/json'`、`A=http://localhost:18787/api/v1`。
- alice のノートを作り、`id` を `N` に入れる: `$V capture edit-suggestions-note -X POST -H "$C" -H "$J" -d '{"title":"手順","markdown":"# 準備\n\n鍵をを用意する。\n\n# 確認\n\n鍵を回す。"}' $A/notes`。

- **出す。** `$V capture edit-suggestions-create -X POST -H "authorization: Bearer $S" -H "$J" -H 'if-match: "0"' -d '{"original":"をを","replacement":"を","reason":"重なっている"}' $A/notes/$N/edit-suggestions`。201 で `status` が `open`。`id` を `G` に入れる。`$V sql "select version, body from notes"` は変わらない。
- **送り直す。** 同じ要求をもう一度送ると同じ `id`。`$V sql "select count(*) from note_suggestions"` は `1`。
- **断る。** `original` を `鍵を`（2 か所）にすると `TEXT_NOT_UNIQUE`、`準備`（見出し）にすると `ORIGINAL_NOT_PLAIN`、`replacement` を `[を](/x)` にすると `REPLACEMENT_NOT_PLAIN`。どれも 422 で、行は増えない。
- **ほかの人とトークンからは決められない。** `$R` で一覧を読むと 404。`$S` で `apply` を送ると 403。
- **確かめて入れる。** `$V capture edit-suggestions-list -H "$C" $A/notes/$N/edit-suggestions` で `state` が `ready`。`$V capture edit-suggestions-apply -X POST -H "$C" -H "$J" -H 'if-match: "0"' -d '{}' $A/notes/$N/edit-suggestions/$G/apply` が 200 で、`draft.version` が `1`、`draft.markdown` は「をを」だけが「を」に変わり、`draft.publishedRevision` は `null` のまま。同じ要求をもう一度送っても同じ応答。
- **段落が変わった案。** `回す` を `回します` にする案を `if-match: "1"` で出してから、下書きの「鍵を回す。」を「鍵を右に回す。」に書き換える（`PATCH /notes/$N`）。一覧の `state` が `needs_review` になり、いまの `version` で `apply` しても 409 `SUGGESTION_OUTDATED` で、下書きは変わらない。`{"outcome":"handled"}` で `close` すると 200。
- **関係を出して入れる。** bob で「# 手順\n\ngit reset で戻す。」のノートを公開し、`id` を `T` に入れる。`$V capture edit-suggestions-relation -X POST -H "authorization: Bearer $S" -H "$J" -H 'if-match: "<いまの version>"' -d '{"kind":"supplements","source":{"evidence":"<alice の下書きにある文>"},"target":{"noteId":"'$T'","revision":1,"evidence":"git reset で戻す。"},"reason":"戻し方が書いてある"}' $A/notes/$N/relation-suggestions` が 201。`apply` すると、`GET /notes/$N/draft/relations` に 1 件出て、`draft.markdown` は変わらない。画面で決めるなら、`apply` の代わりに `/notes/$N/edit` の `button "関係の提案（1 件）"` から「採用する」を押す。もう 1 件出してから bob がノートを非公開にすると、一覧から消える。
- **読者から送る。** alice で `$N` を公開し、`SB=$($V login bob)` の Cookie で `{"exact":"右に","prefix":"鍵を","suffix":"回す。","revision":1,"replacement":"左に"}` を `$A/notes/$N/reader-suggestions` に送ると 201。alice の下書きの `version` は変わらず、alice の一覧に `origin.kind` が `reader` で出る。同じ要求を送り直しても同じ `id`。取り下げると `status` が `withdrawn`。
- **読者が画面から送る。** bob で `/notes/$N` を開き、本文の文を選んで「修正を提案」を押し、「修正後」を書き換えて送る。「送った修正提案」に「確認待ち」で並び、alice が `/notes/$N/edit` で反映したあとに開き直すと「下書きに反映されました」。同じ流れは `apps/e2e/tests/reader-suggestion.spec.ts`。
- **MCP。** `tool edit-suggestions-mcp "$S" create_suggestion "{\"id\":\"$N\",\"version\":2,\"original\":\"右に\",\"replacement\":\"左に\",\"reason\":\"向きが逆\"}"` のあと、返った `id` を `withdraw_suggestion` に渡すと `status` が `withdrawn`。`$V sql "select status, closed_at is not null from note_suggestions order by id"` が `applied`・`handled`・`withdrawn` で、どれも閉じている。
- **画面で決める。** 2 件出してから、alice で `/notes/$N/edit` を開き、`button "修正提案（2 件）"` を押す。1 件目の「下書きに反映」を押すと「下書きに反映しました」が出て、後ろの本文の 1 か所と件数（1 件）が変わる。2 件目を「見送る」で閉じるとボタンが消え、フォーカスは本文へ移る。`$V sql "select status from note_suggestions order by id"` が `applied`・`declined`。同じ流れは `apps/e2e/tests/every-page.spec.ts` の「編集画面の提案は…」。

## Gotchas

- `original` は Markdown の原文で指定する。画面で見えている文と、エスケープや全角と半角が違うと `TEXT_NOT_FOUND`。
- 新しいノートの `version` は `0` から始まる。
- 案を確かめるときは、`If-Match` に、案を出したときではなく、いまの下書きの `version` を付ける。
