# 自分のノート

公開しないまま置くメモも公開したノートも、本人が 1 か所で見渡して続きを書くための一覧。`GET /me/notes` と `GET /me/notes/counts`、画面は `/me/notes`。

## Sub-features

- `own-notes-list`: `GET /me/notes` は `{"notes":[…],"nextCursor"}`。`pinned` のものが先で、それぞれ `notes.updated_at` の新しい順。題・タグは下書きのもの。`?state=unpublished|changed|public|private`（`changed` は公開したあとに公開していない変更があるもの）、`?tag=`（大文字と小文字、全角と半角を区別しない）、`?title=`（下書きの題と完全に一致。空と 201 文字以上は 400）、`?q=` と `?match=all|partial|literal`（`GET /me/drafts` と同じ決まりで下書きの題か本文を探し、`excerpt` と `highlights` を返す。公開中の版にだけある言葉では見つからない。すべての語で 9 語以上は 400）、`limit`、`cursor`。どの条件も重ねて絞れる。知らない `state` と壊れた `cursor` は 400。
- `own-notes-opening`: 題のないノートは `provisionalTitle` と、その次の行の `opening`。題があれば `opening` は最初の行。`q` で探すと、一致したところの `excerpt` も付く。秘密情報のおそれがあるか調べきれなければどれも `null`。
- `own-notes-counts`: `GET /me/notes/counts` は `{"all","unpublished","changed","public","restricted","private","co_editing","tags":[{"name","count"}]}`。`all` は `unpublished`・`public`・`private` の和で、`changed` は `public` と `private` のうちの数。
- `own-notes-co-editing`: `?state=co_editing` は、自分が共同編集者になっているほかの人のノートを、公開したかによらず `updated_at` の新しい順で、`owner` を付けて返す（`readers` は `null`、`pinned` は `false`）。`counts` の `co_editing` がその数で、`all` とタグには入らない。画面では「共同編集」の絞り込みが、1 件でもあるか選んでいるときだけ出て、行に「持ち主: <名前>」、ピン留めのボタンはない。外されるかゴミ箱に移ると消える。
- `own-notes-pin`: `PUT` / `DELETE /notes/<id>/pin` は `{"pinned":true|false}` で、何度送っても同じ。`notes.updated_at` と `version` は変わらない。ほかの人のノート（管理者でも）とゴミ箱のノートは 404、トークンは `notes:write`。
- `own-notes-private`: ほかの人のノート（管理者でも）とゴミ箱のノートは返さず、数えない。なしは 401、トークンは `notes:read`。どちらも `cache-control: private, no-store`。
- `web-own-notes`: ヘッダーの `link "自分のノート"`（幅 640px 未満ではメニューの `menuitem "自分のノート"`）で `/me/notes`。`navigation "自分のノートの絞り込み"` で状態（「すべて」「未公開」「未公開の変更」「公開中」「非公開」）とタグを 1 つずつ選び、重ねて絞れる。片方を押してももう片方は URL に残る。選んだものは `aria-current="true"` で、選んだタグは `link "タグ「<タグ>」の絞り込みを外す"`（右に ×）になり、押すと外れる。件数は押した先の件数と合うときだけ出る（タグを選ぶと状態の件数が、状態を選ぶとタグの件数が、検索するとどちらも消える）。タグは 10 個までで、残りは「ほかの N 個のタグ」を開く。一覧は「今日」「過去 7 日」「過去 30 日」「それより前」の見出しで分かれ、行を押すと右で開いて書ける。壊れた続きの位置（`?cursor=bad`）では、絞り込みは出したまま、一覧の場所に `alert` と `link "先頭から読み込む"`・`button "再読み込み"`（`/me/notes/tasks` も同じ）。
- `web-own-notes-agent-edited`: トークンで下書きを書き換えると（`PATCH /notes/<id>`）、`GET /me/notes` と `GET /notes/<id>/draft` の `hasUnpublishedAgentEdits` が `true` になり、一覧の行と書く画面の上の行に「AI が編集」の印、公開の確認に「AI が編集した内容が含まれています。」と `link "変更履歴で確認"` が出る。人が続きを書いても残り、公開すると消える。公開中の版と同じ内容にするか、AI の書いたものを含まない版（AI の書き込みの間に人が書いた版も）に戻しても消える。トークンで作ってまだ公開していないノートにも出る。本人の申告の `AI` の印（`aiGenerated`）とは別に出る。
- `web-own-notes-search`: `/me/notes` の上（3 列の画面では一覧の列の上）の `search` の `searchbox "自分のノートを検索"` に言葉を入れて Enter で `?q=…`。状態・タグ・開いているノートは残り、行には書き出しの代わりに一致したところの抜粋が `mark` 付きで出る。一覧の上に「「<言葉>」を含むノート」と `link "検索の言葉を外す"`。公開したノートも下書きの言葉で見つかる。番号の途中にも一致する（`ERR_42` で `ERR_420` も出る。`match=partial` で読む）。`/search` から移ったときの `match=all` は番号全体で照合する。9 語以上なら API を呼ばずに「すべての語で検索できるのは 8 語までです。…」と連続一致の検索へのリンク。JavaScript を切っても送れる。
- `web-own-notes-readers`: 読まれたノートの行に「N 人に読まれました」（API の `readers`）。同じ人が読み返して回数（`views`）が人数より多いと「N 人に計 M 回読まれました」。0 のノートには出ない。
- `web-own-note-pane`: `/me/notes/<id>` は幅 1024px 以上で絞り込み・一覧・書く画面の 3 列、狭い幅では書く画面と `link "自分のノートに戻る"` だけ。開いている行に `aria-current="page"`。保存（入力が止まって 1.5 秒）のあと、一覧の題・並びが替わり、フォーカスは残る。打った直後に絞り込みを替えても本文は残り、別の行を押すと保存してから移る。`link "広げる"` で `/notes/<id>/edit` に移って書き、ブラウザーで戻ると、書いた本文が右に出て、続けて打っても食い違いにならない。通信を切って打つと、別の行を押しても移らず右下にわけが出る。自分のノートでなければ `/me/notes` へ移る。
- `web-own-note-pin`: 一覧の行の `button "「<題>」をピン留め"` を押すと、行が先頭の「ピン留め」に移り、`aria-pressed` が替わってフォーカスはボタンに残る。もう一度押すと元の日付の組に戻る。書いている途中に押しても本文は残る。通信を切って押すと右下にわけが出て、並びは変わらない。
- `web-today-note`: 絞り込みの上の `link "今日のメモ（日本時間）"` と、ヘッダーの検索で何も入力していないときの `option "今日のメモを開く（日本時間）"`。両方に日本時間の日付が付き、午前 0 時に切り替わる。保存中に日付が変わったら押した日のメモが開く。`GET /me/notes?dailyDate=2026-12-22` で今日（日本時間）のメモがなければ `/notes/new?dailyDate=2026-12-22`（題が入り、PC では本文にカーソル。打つまで作らない）、あれば `/me/notes/<id>`。日付だけを題にした通常の投稿を別に作り、メモの題を変えてからもう一度押すと、その作ったノートが開く（2 つ目を作らない。いったん新しいノートを開いてから確かめる。ルーターが前の行き先を持っていないかを見るため）。書いている途中に押しても保存してから移る。新しいノートの画面で書いてから開き直し、ブラウザーで戻ると、書いた本文が残っていて、続けて打っても 2 つ目はできない。保存できないときは移らず右下にわけが出る。`/me/notes/today` を直に開いても同じ所へ移る。ログインしていなければ、`/me/notes/today` は `/login?next=%2Fme%2Fnotes%2Ftoday` に移り、ログインすると今日のメモを開く。
- `open-tasks`: `GET /me/tasks` は `{"notes":[{"id","title","provisionalTitle","updatedAt","version","tasks","taskLines","taskDetails","moreTasks"}],"nextCursor"}`。`tag` で下書きのタグを絞る。`taskDetails` はタスクの文・行番号と、見出し、親項目、同じ段落の続き、引用の印を返す。下書きの本文に済んでいない `- [ ]` のある自分のノートだけを、`updatedAt` の新しい順に。コードブロックの中・HTML のコメントやブロックの中・`- [x]`・ゴミ箱・タグ「ひな形」のノート・ほかの人のノート（管理者でも）は出ない。`taskLines` は `tasks` と同じ順の行番号（1 から）。本文に秘密情報のおそれがあれば 3 つとも `null`。1 つのノートで返すタスクは 500 件までで、まだあれば `moreTasks` が true（画面は「未完了 500 件超（先頭の 500 件を表示）」）。長いノート（合わせて 100 万文字）かタスク 500 件を読んだら、`limit` より少なくても返して `nextCursor` を付ける。なしは 401、トークンは `notes:read`、`cache-control: private, no-store`。
- `web-open-tasks`: 絞り込みの上の `link "未完了タスク"` で `/me/notes/tasks`。選んだタグを引き継ぎ、ページを送っても残る。`link "タグ「<タグ>」の絞り込みを外す"` で全件に戻る。見出し・完了済みの親・条件の続き・引用を見分けられ、ノートごとの未完了の件数を押すと折りたためる。題を押すと `/me/notes/<id>`、各タスクを押すと `/me/notes/<id>#task-<version>-<行番号>` で開く。同文のタスクを 2 つ置き、後ろを選んでその行だけに書き足せることを確かめる。版が変わっていれば行には移らない。書いている途中に押すと保存してから移り、いま書いたタスクも出る。なければ「未完了タスクはありません。…」。`link "自分のノートに戻る"` で戻る。

## Driving it with verify.sh

- alice で、まだ公開していないノート・公開したノート・非公開で公開したノート・ゴミ箱のノートを作り、bob でも 1 つ作る。古い日時は `$V sql "update notes set updated_at = now() - interval '20 days' where id = '<id>'"` で作る。
- `$V capture own-notes -H "authorization: Bearer $W" http://localhost:18787/api/v1/me/notes` と `/me/notes/counts` の件数が合う。bob のトークンでは bob のものだけ。
- 画面で `/me/notes` を開き、状態とタグを順に押して、件数の出ている所では件数と一覧が合い、選んだ 2 つに `aria-current="true"` が付くことを見る。

**`web-open-tasks` の追加確認。** タスクから開くと URL の行指定が消える。書き足して保存し、読み込み直すと前の位置が戻る。古い版のリンクを開くと最新の一覧への案内が出る。自分で行を選べばその行を完了できる。
