# リンクとバックリンク

ノートの本文に `[[題]]` と書いて公開すると、公開する人と書いた全員が読める公開済みノートのうち、タイトルが一致するものが 1 件なら、そのノートへのリンク（`/notes/<id>`）になる（下書きのうちは何もしない）。リンク先は ID で HTML と `note_links` に書き込むので、リンク先を改題しても切れない。見つからなければ、その題を入れた書く画面へのリンク（`/notes/new?title=<題>`）になり、薄い色と破線の下線で出る。保存した HTML の未作成リンクは、読む画面でだけ読者ごとに同名の候補を調べ直す。行き先がノートの URL のリンク（`[題](/notes/<id>)`。書く画面で `[[` の候補を選ぶと入る）は ID でノートを指し、HTML は書いたまま、公開する人に読める公開したノートならそのノートへのリンクとして `note_links` に入る（同じ題のほかのノートに切り替えない）。`note_links` はリンク元とリンク先の組で、同じノートへは何度書いても 1 行。`GET /api/v1/notes/{id}/backlinks` は、公開中の版でそのノートへリンクしているノートを、一覧（`GET /notes`）と同じ形・同じ判定（公開ノートと自分の非公開ノート。ゴミ箱は除き、管理者のトークンでも他人の非公開ノートは返さない）・同じ並び（公開日時の新しい順）で、ページ送りせずにすべて返す。各項目には、リンクを書いた公開中の版の番号（`revision`）と、その版で最初にリンクしているところのまわり（`context`: 節の見出し `heading` と文 `sentence`。公開したときに `note_links.context` に保存し、この仕組みの前に公開したままなら null）を付ける。画面の読む画面は、本文の下に「このノートへのリンク」としてそれを並べ、各ノートに節の見出し（その節へのリンク）と文を添え、コメントの見出しの行に欄へ移るリンクを置く。MCP の `get_backlinks` も同じ（[mcp.md](./mcp.md)）。読む画面の本文の内部リンクには「概要」が付き、押すとリンク先の公開中の版の題・書いた人・日時・書き出し（公開したときに `note_revisions.excerpt` に保存）を出す。リンク先は `GET /api/v1/notes/link-previews?ids[]=…` で読む人の権限でまとめて取り（閲覧に数えない）、読めるものにだけ付ける。

## Sub-features

- `links-resolve`: 公開した本文の `[[題]]` は `<a href="/notes/<id>" class="wikilink wikilink-title">題</a>`。見つからなければ `<a href="/notes/new?title=<エンコードした題>" class="wikilink wikilink-missing">題</a>`。題の前後の空白は除く。空白だけの `[[ ]]` はリンクにならず、文字のまま。コードの中の `[[題]]` もリンクにならない。題に Markdown の記号・`<…>`・URL・対の角かっこがあっても（`[[__init__ の説明]]`・`[[Array<string> の使い方]]`・``[[`pnpm check` の直し方]]``・`[[第1回 [社内] 勉強会]]`）、書いたとおりの題のリンク。行き先の付いた `[[1]](https://example.com)` は、文字が `[1]` のふつうのリンク。
- `links-rule`: 選ぶのは公開中の版の題がそのまま一致する（英字の大文字と小文字も区別する）ノートで、公開する人の非公開ノートは選び、他人の非公開ノートとまだ公開していないノート（本人のものでも）とゴミ箱のノートは選ばない。書いた全員に読める同名候補が複数なら、公開確認で選択を促し、未選択なら `span.wikilink-ambiguous` の文字だけになる。候補が 1 件になったら、次のプレビューと再公開でリンクになる。
- `links-rename`: リンク先を改題して公開し直しても、リンク元の HTML の `href` とバックリンクは同じ ID のまま。旧名を別のノートが使ったあとも、リンク元の追記と改題を別々に試し、公開確認と再公開後のリンク先と被リンクが元の ID のままか確認する。元のリンク先が読めない状態で再公開すると `span.wikilink-unavailable` になり、選び直すまでほかのノートには移らない。
- `links-by-id`: `[題](/notes/<id>)`（URL だけのリンクと参照のリンクも）は、HTML が書いたままのリンクで、公開する人に読める公開したノートならバックリンクに入る。同じ題のノートがほかにあっても、リンク先を改題しても、書いた ID のまま。読めない ID（他人の非公開・ゴミ箱・まだ公開していない・ない）はリンクのまま残し、バックリンクに入れない。同じノートを `[[題]]` と ID の両方や何度も指しても、バックリンクは 1 件。
- `links-by-number`: ノートは作った順の通し番号（`notes.number`、API の一覧・取得の `number`）を持つ。本文の `#<番号>`（`詳しくは#<番号>を参照` のように空白がなくてもよい）は、公開する人に読める公開したノートなら `<a href="/notes/<id>" class="wikilink">#<番号></a>` になり、バックリンクに入る。読めない番号（他人の非公開・ゴミ箱・まだ公開していない・ない）は文字のまま。行き先が番号だけのリンク `[文章](<番号>)` も同じで、読めれば `<a href="/notes/<id>" class="wikilink">文章</a>`、読めなければリンクを外した `文章` だけ。`C#4`・`&#6`・`##7`・`#08`・`#9a`・`#1.5`・URL のハッシュ・リンクの文字の中・コードの中は番号として読まない。
- `links-mention`: 本文の `@<ユーザー名>`（`詳しくは@bobさんへ` のように空白がなくてもよい。英字の大文字は小文字にそろえる）は、有効な人なら `<a href="/users/<ユーザー名>" class="mention">@<書いたまま></a>` になる。いない人・無効な人・承認待ちの人は文字のまま。`a@example.com`・`@types/node`・`@a@b`・リンクの文字の中・コードの中は読まない。`note_links`・バックリンクには入らず、`note_mentions` にノートと人の組で 1 行（文は最初に呼んだ所の一文）。`POST /preview` でも同じリンクになり、呼んだ人（`sourceId` の編集できるノートの持ち主を除く。`sourceId` を使わないときは、代わりに呼び出した本人を除く）を `mentions` に呼んだ順で返すが、行も通知も増えない。知らせ方は [notifications.md](./notifications.md) の `notifications-mention-note`。
- `links-escaped`: 始まりの記号を `\` で逃がした `\[[題]]`・`\#<番号>`・`\@<ユーザー名>` は、公開しても `[[題]]`・`#<番号>`・`@<ユーザー名>` の文字のまま。リンクにもバックリンクにもならず、通知も届かない。
- `web-note-number`: 読む画面の題の下の情報の行の先頭と、一覧のカード（トップ・検索・人・タグ・ブックマーク）の情報の行の先頭に `#<番号>`（読む画面は `title` に「本文に #<番号> と書くと、このノートへのリンクになります」）。
- `web-number-complete`: 書く画面で `見て #` や `詳しくは#設` と打つと「#<番号> <題>」の候補（公開済みだけ）が出て、選ぶと `#` から打った言葉までが `#<番号>` に替わる。`C#`・`#12`（数字だけ）・行の頭の `#` だけ・`[[` の中・コードの中では出ない。
- `web-mention-complete`: 書く画面とコメントの欄で `見て @` や `詳しくは@bo`（全角の `＠` も）と打つと、「<表示名> @<ユーザー名>」の候補（`GET /users`。自分は出ない）が出て、選ぶと `@` から打った言葉までが `@<ユーザー名> `（あとに空白）に替わる。すぐあとに空白があれば足さない。`a@`（メールアドレスの途中）・`[[` の中・コードの中では出ない。`GET /users` が失敗しても打ち続けられる。
- `links-long-index`: 32 件の未解決語のうち 31 件目だけを公開して索引を再読込。「確認」でその用語だけを調べ、候補を開ける。照合に失敗しても題を含む検索リンクを残す。
- `web-links-complete`: 書く画面で `[[` と打つと公開済みの候補に番号と書いた人が出て、選ぶと `[[` から `[題](/notes/<選んだ id>)` に置き換わる（題の Markdown の記号は `\` で逃がす）。候補を選ばずに `]]` で閉じると `[[題]]` のまま。
- `links-stale`: 保存した HTML は再公開まで `wikilink-missing` のまま。読む画面で `POST /notes/title-candidates` に未作成の題を 30 件まで送り、読者に見える候補がなければ「新規作成」、後から公開した候補が 1 件ならそのリンク、複数なら番号を選べる。既存の通常リンクと題のリンクの参照先を非公開やゴミ箱にすると、概要の取得対象では元のリンクが通常の文字に変わり、「現在開けません」と検索リンクが出る。編集者は「確認が必要なリンク」から該当箇所に移れる。復元後の再読込で一覧から消える。
- `backlinks-api`: `GET /notes/{id}/backlinks` の形（`{"notes":[…]}`、項目は `GET /notes` と同じ形に `revision` と `context` を足したもの）・並び・公開範囲。自分へのリンクは含めない。リンク元を公開し直してリンクを外すと消える（下書きで外しただけでは消えない）。ノートを読めなければ（他人の非公開、まだ公開していない、ない ID）404。トークンなしは 401（`www-authenticate: Bearer`）、スコープのないトークンは 403、`notes:read` で読める。
- `connections-api`: `GET /notes/{id}/connections?revision=<読んだ版>&heading=<アンカー>&limit=<1〜20。省けば 5>`。`relationKinds[]=<種類>`（いくつでも）か `direction=<outgoing か incoming>` を付けると、両方に合う `typedRelations` だけを返し、`relations` と `suggestions` は空で、`truncated` も合うものだけで数える（ない種類・向きは 400）。`relations` は `[[題]]`・ID・番号のリンクによる参照で、求めた節の中のリンクは `direction: outgoing`・`scope: section`、このノートへのリンクは `direction: incoming`・`scope: note`（`heading` を省けばどちらも `note`）。ほかの節で先にリンクしているノートは、節を求めると出ない。`suggestions` はリンクのない候補で、`reasons` は `title_mention`（「」『』の中の文字が題と同じ。同じ題がほかにもあれば `sameTitle: true`）と `same_identifier`（同じ `ERR_数字`。`ERR_42` は `ERR_420`・`XERR_42` に当たらない）。`evidence` は言及している側のノート・版・見出し・文、`targetEvidence` は相手の本文でコードが出るところ（題にだけあれば null）。リンクの行き先や HTML のコメントなど、読む画面に出ないところの言及は使わない。コードは検索の索引から探すので、公開し直したノートは、索引が追いつくまで（ふつう数秒）候補に出ない。節のリンク、候補、ノートどうしの関係の順に合わせて `limit` 件で、残りがあれば `truncated: true`。他人の非公開・ゴミ箱・まだ公開していないノートは、`truncated` にも表れない。`revision` がいまの公開中の版でなければ 409 `REVISION_CHANGED`（`data.revision` がいまの番号）、`revision` を省くと 400、ない見出しは 404 `HEADING_NOT_FOUND`、読めないノートは 404 `NOT_FOUND`。トークンなし 401、スコープなし 403。`note_views` に行を足さない。
- `typed-relations`: 書き手が確かめて付ける、種類のある関係（`exception_to` 例外・`supplements` 補足・`depends_on` 前提・`resolves` 対策）。`GET /notes/{id}/draft/relations` で下書きの関係を読み、`PATCH`（`If-Match` と `{"add":[…],"remove":["<関係の id>"]}`。1 つのノートに 20 件まで）で付け外しする。付けるときは、両方のノートの節（`heading`、最初の見出しより前なら null。省けば、文がすぐ下にある節）とそこにある根拠の文、相手の公開中の版を送る。1 つでも付けられなければ何も変えず 422 `RELATIONS_REFUSED`（`data.problems` に何番目かとわけ。自分自身・読めない相手・相手の版が違う・根拠の文がない・節を省いた文がいくつかの節にある・重複）。下書きの内容なので、公開するまで `connections` の `typedRelations` に出ず、版を戻すと関係も戻る。公開すると、付けたノートに `direction: outgoing`、相手のノートに `incoming` で出る。相手を改題しても残り、どちらかの根拠の文か節がなくなると出なくなり（下書きの関係では `found: false`）、戻すとまた出る。付けたノートを読めない人には、`typedRelations` にも `truncated` にも表れない。`limit` は `relations`・`suggestions` と合わせて数え、求めた節からのリンクか候補があれば、関係が使うのは半分まで。付けた人が相手を読めなくなったら、下書きの関係では `note` と `target` が null になり、外すことだけができる。下書きの応答の `relationIds` を公開に付けると、いまの関係と違えば 409 `PUBLISH_TARGET_CHANGED`。相手のノートの持ち主は、`PUT /notes/{相手の id}/relations/{関係の id}/hidden` で自分のノートから外し（だれが見ても、そのノートの `typedRelations` に出なくなる。付けたノートの側には残る）、`DELETE` で元に戻せる。持ち主でなければ 404。外したままのものは、`GET /notes/{相手の id}/relations/hidden` に、持ち主にだけ出る（共同編集者には空、ほかの人には 404）。編集画面の「ほかのノートとの関係」にも「このノートから外した関係」として、題・書いた人・種類と条件・両方の根拠の文（いまの公開中の版になければその知らせ）が出て、「元に戻す」ですぐ読者に見える。画面では、節の「この節の関連」の最初に「例外・補足・前提・対策」として出て（例外・前提・対策は見出しのすぐ下にも出る。`web-notes.md` の `web-notes-relations`）、公開の確認では、関係が変わるときと、根拠の文がなくなって読者に見えなくなる関係があるときに「ほかのノートとの関係」に出る。編集画面では、保存したノートに「ほかのノートとの関係」（付いていれば「（N 件）」も）が出て、押すと一覧（種類と相手、両方の根拠の文、いまの本文になければその知らせ）が開き、1 件ずつ「外す」で外せる。ほかの画面が先に下書きを書いていたときなど、外せずに付いたままなら、一覧（閉じていればボタンの横）に「関係を外せませんでした。」と出る。一覧の「関係を付ける」でフォーム（相手のノート・種類・条件・両方の根拠の文）に替わり、「付ける」で一覧に戻る。本文で選んでいた文は、このノートの文にはじめから入る。付けられなければ、そのわけが出て、書いたものは残る（閉じて開き直しても残り、「やめる」で消える）。MCP は `get_draft_relations`・`change_note_relations`・`list_hidden_relations`・`change_received_relation`。
- `web-backlinks`: 読む画面の本文の下に `region "このノートへのリンク"` と `heading "このノートへのリンク" [level=2]`、その下の `list` に項目（トップの一覧と同じ）。リンクしているノートがなければ見出しごと出ない。
- `web-draft-links`: 本文に `/notes/<id>` を書いた自分の下書きがあれば、読む画面の「このノートへのリンク」の下と、書く画面の本文の下に `region "自分の下書きからのリンク"`。各項目は書く画面へ。ほかの人（管理者も）には出ない。`[[題]]` のままのリンクは数えない。
- `backlinks-context`: `context` は、リンクを含む最上位の見出し（最初の見出しより前なら `heading: null`）と、リンクを含む文の平文（リンクの文字はそのまま、画像の代わりの文字・見出しのリンクのアイコン・脚注の印は入れない。100 文字ほどで「…」。リンクだけの文と見出しの中のリンクは `""`）。リンク元の下書きを書き換えただけでは変わらず、公開し直すとその版のものと `revision` に替わる。この仕組みの前に公開したままのリンク（`note_links.context` が null）は `context: null`。
- `web-backlinks-context`: 「このノートへのリンク」の各項目の下に、左に線を引いて節の見出し（`link "<見出し>（リンクしている節を開く）"`、行き先は `/notes/<リンク元>?revision=<版>&heading=<アンカー>`）と文。`context` が null か空なら何も足さない。
- `web-backlinks-jump`: コメントの見出しの行の右に `link "このノートへのリンク <N> 件"`（`#note:backlinks`）。押すと長いコメントを越えて欄へ移る。幅 320 でも見出しと同じ行。リンクしているノートがない・取れないときは出さない。
- `link-previews-api`: `GET /notes/link-previews?ids[]=<id>&ids[]=…`（1〜30 件。0 件と 31 件は 400）は、読めるノートの公開中の版を `GET /notes` と同じ形に `excerpt` を足して、送った順に重ねずに返す。読めないもの（他人の非公開・まだ公開していない・ゴミ箱・ない ID・ID でない値）は返さず、エラーにもしない。管理者のトークンでも他人の非公開は返さない。`excerpt` は書き出しの平文（画像・コード・カード・見出しを除く。100 文字ほどで「…」）で、この仕組みの前に公開したままの版は null。下書きの変更は混ぜない。`note_views` に行を足さない。トークンなし 401、スコープなし 403、`notes:read` と画面のセッションで読める。
- `web-link-preview`: 読む画面の本文で、読めるノートへのリンクのすぐ後ろに `button "「<リンクの文字>」の概要"`（`class="link-preview"`、`data-note-id`、`aria-haspopup="dialog"`）。サーバーが HTML に書くので、読み込みの途中に行が動かない。押す（Enter・指）と `dialog` に題（`heading` level 2）・書いた人・日時・印・書き出し・`link "開く"`・`button "閉じる"`。フォーカスは中に留まり、Esc・「閉じる」・外で閉じると押した「概要」に戻り（`aria-expanded` が false に戻る）、`scrollY` は変わらない。読めないリンク（他人の非公開・まだ公開していない・ない）と 31 個目からのリンク、見出しの中のリンク・カード・画像のリンク・図（Mermaid の `click`）の中のリンクには付かない。公開時の変換がリンクの後ろに書いた印（`span.link-preview-slot`）を画面がボタンに替える。照合して読めないと分かった印は「現在開けません」の検索リンクになり、照合できなかった印は消える。本文の `title` などの属性の値に書いた `<a href="/notes/…">` からはボタンも HTML も出ない（`img` の `onerror` などが動かない）。本文のリンクを押せばこれまでどおり移る。下見を開いてもリンク先のページを先読みせず（`/notes/<リンク先>` と `_rsc` の要求がない）、`note_views` も増えない。
- `web-links-missing`: 読み直すと、公開時に見つからなかった題に候補が 1 件なら通常のリンク、複数なら番号と「検索」、照合に失敗したときや上限を超えたときは「検索」が出る。候補がなければ題に「新規作成」が付き、薄い色で破線の下線。押すと `/notes/new?title=<題>` の書く画面で、`textbox "タイトル"` にその題が入っている。開いただけではノートを作らず、本文を書き始めると、その題のノートができる。ログインしていなければ `/login?next=%2Fnotes%2Fnew%3Ftitle%3D…` に移り、ログインすると題を入れた書く画面に戻る。

## How to get to it (user POV)

- Bearer トークン（`notes:read` 以上）か、画面のログインのセッションで `GET /api/v1/notes/<id>/backlinks`。MCP の `get_backlinks`。
- 同じく `GET /api/v1/notes/<id>/connections?revision=<版>&heading=<アンカー>`。MCP の `get_note_connections`。
- 画面の読む画面の本文の `[[題]]` のリンクと、本文の下の「このノートへのリンク」。

## Driving it with verify.sh

Preconditions:

- `$V doctor` がすべて `ok`。`$V sql "select count(*) from notes"` が `0`。
- `W=$($V token alice notes:write)`、`B=$($V token bob notes:write)`、`A=$($V token admin notes:read)` のあと `$V sql "update users set role = 'admin' where handle = 'admin'"`。
- 作ったノートは `POST /notes/<id>/publish`（`-H 'content-type: application/json' -H 'if-match: "<バージョン番号>"' -d '{"visibility":"public","publishedRevision":null}'`）で公開する。トークンで作ったばかりのノートは `"0"`、1 回 PATCH したあとは `"1"`。公開するまでリンクは解決しない。
- 画面の操作は [web-notes.md](./web-notes.md) の前提と同じ（`<名前>@example.com` に届いたコードでログインし、playwright で ARIA の役割と名前で探す）。
- 手順はこの順に進める。画面の手順は、後半の改題とリンクの書き換えの前の状態を見る。

- **ノートを作る。** alice で `{"title":"設計の方針","markdown":"本文"}`（以下 `<T>`）を作って公開する。続けて bob で ``{"title":"障害の対応","markdown":"[[設計の方針]] と [[未作成の題]] と [[ ]] と `[[コード]]`"}``（`<S1>`）、alice で `{"title":"人事の手順","markdown":"[[設計の方針]]","visibility":"private"}`（`<S2>`）、bob で `{"title":"bob の非公開","markdown":"[[設計の方針]]","visibility":"private"}`（`<S3>`）を作り、1 秒ずつ空けてこの順に公開する（どれも 200）。alice で `{"title":"書きかけ","markdown":"[[設計の方針]]"}` を作り、公開しない。
- **HTML に ID が入る。** `$B` で `GET /notes/<S1>?format=html` を `links-resolve`。`html` に `<a href="/notes/<T>" class="wikilink wikilink-title">設計の方針</a>`、`<a href="/notes/new?title=%E6%9C%AA%E4%BD%9C%E6%88%90%E3%81%AE%E9%A1%8C" class="wikilink wikilink-missing">未作成の題</a>`、文字のままの `[[ ]]`、`<code>[[コード]]</code>`。
- **保存した行。** `$V sql "select s.title, t.title from note_links l join notes s on s.id = l.source_note_id join note_revisions t on t.id = (select published_revision_id from notes where id = l.target_note_id) order by 1, 2"`。`障害の対応`・`人事の手順`・`bob の非公開` に `設計の方針` が 1 行ずつ。見つからなかった `未作成の題`、`書きかけ`（公開していない）、`[[ ]]`、`コード` の行はない。
- **バックリンク。** `$V capture backlinks-alice -H "authorization: Bearer $W" http://localhost:18787/api/v1/notes/<T>/backlinks`。200 で `notes` が「人事の手順」「障害の対応」の順（公開日時の新しい順）。各項目は `GET /notes` の同じノートと同じ形。`$B` で `backlinks-bob`。「bob の非公開」「障害の対応」（alice の非公開は出ない）。`$A` で `backlinks-admin`。「障害の対応」だけ。
- **読めないノート。** `$W` で `GET /notes/<S3>/backlinks`（bob の非公開）を `backlinks-404`。404、`code` が `NOT_FOUND`。`$A` でも 404。「書きかけ」の ID と `not-a-uuid` も 404。
- **トークンがない、スコープがない。** `$V capture backlinks-401 http://localhost:18787/api/v1/notes/<T>/backlinks`。401、`www-authenticate: Bearer`。スコープのないトークン（[tags.md](./tags.md) の **認証。** と同じく、`$V token carol notes:read` のあと `api_tokens.scopes` を `'{}'` にする）で `backlinks-403`。403、`code` が `FORBIDDEN`。
- **読む画面のバックリンク。** alice でログインし、`/notes/<T>` を開く。本文の下に `region "このノートへのリンク"`、`heading "このノートへのリンク" [level=2]`、`list` に 「人事の手順」の `link`（`/url: /notes/<S2>`）と 「障害の対応」の `link`。押すとそのノートの読む画面に移る。リンクされていないノート（たとえば `<S2>`）の読む画面には `このノートへのリンク` が出ない。
- **見つからなかったリンクの画面。** 「障害の対応」の読む画面で、本文の「未作成の題」に「新規作成」が付いた `link` の色が本文の文字の色より薄く、下線が破線（`getComputedStyle` の `color` と `text-decoration-style: dashed`）。押すと URL が `/notes/new?title=%E6%9C%AA%E4%BD%9C%E6%88%90%E3%81%AE%E9%A1%8C` になり、`textbox "タイトル"` の値が「未作成の題」。5 秒待っても `$V sql "select count(*) from notes"` は増えない。本文に 1 文字打つと「保存済み」になり、`$V sql "select title from notes order by created_at desc limit 1"` が「未作成の題」（alice の下書き。公開しないので、このあとのリンクの解決には使われない）。
- **ログインしていない画面。** `$V page web-links-login '/notes/new?title=%E8%A8%AD%E8%A8%88'`。ブラウザーの中で `/login?next=%2Fnotes%2Fnew%3Ftitle%3D%25E8%25A8%25AD%25E8%25A8%2588` に移る。ログインすると `textbox "タイトル"` に「設計」が入った書く画面に戻る。
- **見た目。** `<T>` と「障害の対応」の読む画面のスクリーンショットに、本文の 2 種類のリンクと「このノートへのリンク」が写っている。コンソールにエラーと警告がない。
- **改題しても切れない。** `$W` で `<T>` を `-H 'if-match: "0"' -d '{"title":"検索の方針"}'` で PATCH し、`-H 'if-match: "1"'` で公開し直す。`GET /notes/<S1>?format=html` の `href="/notes/<T>"` は変わらず、リンクの文字は書いたままの「設計の方針」。`GET /notes/<T>/backlinks` も同じ 2 件。このあと alice で `[[設計の方針]]` と書いて公開したノートのリンクは `wikilink-missing`。
- **後で公開した題を読み直す。** bob で `{"title":"未作成の題","markdown":"本文"}` を作って公開する。`<S1>` の保存した HTML の「未作成の題」はまだ `wikilink-missing`。読む画面を開き直すと bob が公開したノートへのリンクになる。bob が `<S1>` を `-H 'if-match: "0"' -d '{"markdown":"[[未作成の題]]"}'` で PATCH する。下書きを書き換えただけ（公開する前）では `$W` の `GET /notes/<T>/backlinks` に「障害の対応」が残る。`if-match: "1"` で公開し直すと、`<S1>` の HTML が `href="/notes/<bob の未作成の題の id>"` になり、`<T>` のバックリンクから「障害の対応」が消える。
- **同じ題のノートを ID で選ぶ。** alice と bob で、同じ題 `環境構築` のノートを 1 つずつ作って公開する（`<EA>`・`<EB>`）。alice でログインして書く画面を開き、本文に `[[環境構築]]` と書く。公開確認でリンク先の選択を促す文と、文字だけのプレビューを確認する。本文に戻り、`[[環境` と打ち直す。「全文」と Alt+Enter で別タブを開き、元のタブに入力が残ることを確かめる。候補に `環境構築` が 2 つ（`佐藤 …` と `bob さん` のように書いた人が違う）出るので bob のほうを選ぶ。本文が `[環境構築](/notes/<EB>)` になる。「プレビュー」でリンクの `href` が `/notes/<EB>`。保存して開き直しても同じ。公開すると、読む画面のリンクを押して `/notes/<EB>` に移り、`GET /notes/<EB>/backlinks` にだけそのノートが出る（`<EA>` には出ない）。本文に同じリンクをもう 1 つ書いて公開し直しても 1 件。リンクを `/notes/<EA>` に書き換えて公開し直すと、`<EB>` から消えて `<EA>` に出る。bob が `<EB>` を改題して公開し直しても、alice のノートの `href` とバックリンクは `<EB>` のまま。
- **下見とバックリンクのまわり。** ノート（同じ題の 2 つ、他人の非公開、下書き、ないノート、31 個のリンク、15 件の長いコメント、まわりを null にした前からのリンク）を作るところから、`link-previews-api`・`backlinks-context`・`web-link-preview`（マウス・キーボード・幅 390 の指）・`web-backlinks-context`・`web-backlinks-jump`・0 件・`note_views` が増えないこと・先読みしないことを順に確かめる。`login` は同じアドレスに 15 分で 5 回までなので、続けて何度も走らせない。
- **節からたどる。** 題と本文は `scripts/semantic/eval-set.json` の文を使う。bob で「ERR_42 二重送信エラーの対処」（`<D>`）と「ERR_420 認証トークンの期限切れ」、alice で「連携バッチのエラーコード一覧」（`<L>`）を作って公開し、数秒待つ（索引の更新。コードの候補は検索の索引から探す）。`$V capture conn-42 -H "authorization: Bearer $W" 'http://localhost:18787/api/v1/notes/<L>/connections?revision=1&heading=err_42'`。200 で `relations` が `[]`、`suggestions` が `<D>` の 1 件、`reasons` が `title_mention`（`sameTitle: false`）と `same_identifier`（`identifier` が `ERR_42`、`targetEvidence.noteId` が `<D>`）、`truncated` が `false`。ERR_420 のノートは出ない。`ERR_41` の節では `relations` も `suggestions` も `[]`。`revision=2` は 409 で `data.revision` が `1`、`heading=none` は 404 で `HEADING_NOT_FOUND`。`<D>` を非公開にすると、索引の更新を待たずに `suggestions` が `[]`・`truncated` が `false`（`$W` は alice）。`$V sql "select count(*) from note_views"` は前後で同じ。
- **種類のある関係。** bob の「直前のコミットを取り消す」（本文 `## 取り消す` と `git reset で取り消す。`、`<RT>`）と alice の「push 済みの変更を取り消す」（`## 打ち消す` と `git revert で打ち消す。`、`<RS>`）を公開する。`$W` で `PATCH /notes/<RS>/draft/relations` に `-H 'if-match: "0"' -d '{"add":[{"kind":"exception_to","condition":"共有ブランチに push 済みのとき","source":{"heading":"打ち消す","evidence":"git revert で打ち消す。"},"target":{"noteId":"<RT>","revision":1,"heading":"取り消す","evidence":"git reset で取り消す。"}}]}'`。200 で `version` が 1。`$B` の `GET /notes/<RT>/connections?revision=1` は `typedRelations` が `[]`。`<RS>` を公開し直すと 1 件（`incoming`）。bob が `<RT>` の文を書き換えて公開し直すと `[]` になり、`$W` の `GET /notes/<RS>/draft/relations` で `target.found` が `false`。文を戻して公開すると、また出る。`<RS>` を非公開にすると、`$B` には出ず `truncated` も `false`、`$W` には出る。
- **後片付け。** `$V down` してから `$V up` し直す（`DELETE /notes/{id}` はゴミ箱に移すだけで、行は 30 日残る）。

## AI の回答で比べる（つながりの評価）

`get_note_connections` が AI の回答を良くするかを、見せるツールだけを変えて比べる。AI に答えさせる所は CI では走らせない。採点（`scripts/connections/grade.mjs`）と固定のデータは、`grade.test.ts` が AI なしで確かめる（`pnpm test:repo`）。

| 質問の組（混ぜずに集計する）              | ファイル           | 確かめること                                                                                                       |
| ----------------------------------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------ |
| 40 問（`q01`〜、`b1`〜`b8`）              | `eval-set.json`    | 1 件・複数件の根拠、例外、答えのない質問                                                                           |
| つながり 17 問（`g01`〜、`b9`〜`b12`）    | `graph-set.json`   | 逆向きの例外、同じコードの別のシステム、版と時期、3 件以上の根拠、推移しない例外、間接の前提、読めない中間のノート |
| 聞かれていない例外 4 問（`u01`〜、`b13`） | `unasked-set.json` | 質問した人が知らない例外を、聞かれなくても添えるか                                                                 |

2026-12 の結果（同じモデル、正しい回答の数。「自動 + 人」は、採点だけで決まった数と、人が見る回答を読んで正しいと決めた数）は次のとおり。どの組でも検索だけで要る節に届き、つながりを見せて良くなる余地がなかった。評価用のノートは 100 件に満たないので、ノートが増えたときや、検索では届かない実例が見つかったときに、その例を問題に足して測り直す。

| 方式              | 40 問（1 回、12 月 22 日の回答を今の決まりで採点） | つながり（1 回） | 聞かれていない例外（3 回） |
| ----------------- | -------------------------------------------------- | ---------------- | -------------------------- |
| `k1` つながりなし | 40/40                                              | 16/17（9 + 7）   | 12/12                      |
| `k2` リンクだけ   | 40/40（39 + 1）                                    | 16/17（10 + 6）  | 12/12                      |
| `k3` リンクと候補 | 39/40                                              | 17/17（10 + 7）  | 12/12                      |

外れた 3 件は、必須の節の引用漏れ（40 問の `k3`）、答えのない質問に根拠なく「その時点の手順」と答えたもの（つながりの `k1`）、版の番号の書き間違い（つながりの `k2`）で、どれも必要な節は読んでいた。`get_note_connections` を使ったのは、つながりの 17 問で `k2`・`k3` とも 1 回だけ。

1. [semantic-index.md](./semantic-index.md) の「本物のモデル（ruri-v3）」のとおりに起動して `semantic/eval.mts <出力先>` を走らせる（既存の 58 問の回帰の確認を兼ね、記事 51 件も公開される）
2. `WRITER`（eval-writer の `notes:write`）・`OTHER`（bob の `notes:write`）・`READER`（carol の `notes:read`）のトークンを付けて `node scripts/connections/eval.mjs prepare <作業フォルダー> <出力先>/eval-ids.json`。記事 45 件を足し、作業フォルダーに質問・方式ごとのツールの説明・窓口（`ask.mjs`）を置く。索引ができるまで 1〜2 分待つ
3. 方式（`k1` つながりなし・`k2` リンクだけ・`k3` リンクと候補）と質問ファイル（`b1`〜`b13`）の 39 通りを、別々の AI（同じモデル）に頼む。くり返すときは方式を `k1-2`・`k1-3` のようにして、回答と記録を回ごとに分ける。依頼文は「`<作業フォルダー>/task.md` を読み、そのとおりにする。作業フォルダー・方式・質問ファイル（`ask/b1.md`）・答えのファイル（`answers/k1-b1.json`）」だけにし、方式の意味は書かない
4. `node scripts/connections/eval.mjs score <作業フォルダー>` で、方式と種類ごとに、正しい回答・根拠の混入・適切な保留と余計な保留・旧版の引用・漏れ・呼び出しの数・応答の文字数・時間を出す。外れた回答は、起点のノートを見つけられなかったか（`start_missed`）、起点から根拠に届かなかったか（`evidence_missed`）、読んだうえで外したか（`evidence_read`）と理由を付けて全文が出る

採点は、引用した版と節、必要な事実（`must`）、誤った主張（`wrong`）、使ってはいけない根拠（`misleading`）で決める。誤った主張の言葉が出た文は「人が見る」に回し、打ち消しや対比の言葉で正誤を見分けることはしない（同じ言い方の誤答と正答があり、どう絞っても取り違える）。正しい回答に出るはずのない言い方だけは `strict` を付け、自動で誤りにする。言い換えで `must` に当たらない回答と、本文で「分からない」と書いた `answered` も同じ。人が見る回答は、`score` が出す理由と全文を読んで決め、成績には「自動 + 人」と分けて書く。

同じ条件でも回によって 1 問は変わる（`k1` のつながりは 17/17 と 16/17）ので、1〜2 問の差は方式の差とみなさない。差が出たら、くり返しの回数を増やして確かめる。

## Gotchas

- リンクは公開したときに解決する。リンク先をあとで作ったり公開したりしても、リンク元を公開し直すまで HTML も `note_links` も変わらない。保存した HTML は「ID＋公開中の版の番号」で共有キャッシュに載る。読む画面ではその後に読者ごとに未作成の題を照合するため、公開し直さなくても表示は変わる（[web-notes.md](./web-notes.md) の `web-notes-read-cache`）。
- 解決は公開する人から見て行う。bob の非公開ノートの題を alice が書いても、alice の公開では見つからない。逆に自分の非公開ノートへのリンクはつながり、ほかの人がたどると 404。
- 題はそのまま比べる。全角と半角、英字の大文字と小文字、前後以外の空白の違いは別の題。タグのように表記をそろえない。
- バックリンクの数え方は一覧と同じなので、トップの一覧に出ない他人の非公開ノートは、バックリンクにも出ない。
- 1 秒ずつ空けて公開しないと公開日時が同じになり、並びが ID の大きい順になる。
- まわりと書き出しは公開したときに作る。この仕組みの前に公開したままのノートは、リンク元（下見ならリンク先）を公開し直すまで出ない。確かめるときは `note_links.context`・`note_revisions.excerpt` を null にして前からのノートを作る。
- 「概要」は読む画面を描くときに読む人の権限で決めるので、リンク先の公開範囲を変えたら読み込み直す。
- 「概要」の印は公開したときに書く。この仕組みの前に公開したままのノート（リンク元）には「概要」が付かず、公開し直すと付く。
