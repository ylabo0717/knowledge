# 利用の記録

使いにくいところを直すために、人の行動（開いたこと、検索、結果を開いた、記事を開いた、公開の確認を開いた、つまずき）を `usage_events` に 1 件 1 行で残す。決まりは `packages/core/src/domain/usage.ts`。画面の行動はブラウザーが `POST /api/v1/usage-events` で送り、トークンでの検索と API が断った操作は API が記録する。

## Sub-features

- `usage-post`: 画面のセッションからは 204。トークンは 403、認証なしは 401、形が違えば 400。同じ `id` の `note_open` を送り直すと、`seconds` が大きいほうになる（ほかの人の `id` は変わらない）。
- `usage-visit`: このサービスを開くと `visit` が 1 件。`detail.from` は、通知のメールのリンク（`?via=mail`）なら `mail`、ほかのサイトのリンクなら `link`、ほかは `direct`。印は開いたあと URL から外れる。画面の中で移る間と、中のリンクを新しいタブで開いたときは送らない。30 分より長く操作しなかったタブをまた使うと `direct` が増える。読み込み直しとログインのあとも `direct` を送るので、続けて使っている途中の `direct`（その人の前の記録から 30 分以内）は、集計の側で除いて数える。ログインしていなければ、ログインしたあとに、はじめのきっかけで 1 件だけ送る。送れなければ、1 分たってから使ったときに同じ ID で送り直す。開いただけの人も `user_active_days` に入る。
- `usage-note-open`: 記事を開くと `note_open` が `seconds: 0` で 1 件。別の画面へ移る・タブを離れると、同じ `id` で秒数を送り直す。自分の記事でも送る。`detail.from` は入口（`updates`・`search`・`header_search`・`outside` など）。
- `usage-search`: 検索のページは結果が出たときに `search` を 1 回。結果を開くと `search_open`（`rank` は 1 から、続きのページは null）。戻っても送り直さない。
- `usage-header-search`: ヘッダーの検索は、記事の候補を開いたときに `search` と `search_open`、開かずに閉じたときに `search` だけを送る。打つたびには送らない。
- `usage-secret`: 秘密情報（`ghp_…` など）を検索すると、行は残るが `detail.q` は null。
- `usage-stumble`: 画面のセッションでの書き込みが断られると `detail` に操作の名前とコード。見つからない画面・エラーの画面・大きすぎるファイルは画面が送る（`operation` は null）。
- `usage-notice`: 要点（目的・記録するもの・誰に見えるか）が、初回の画面（`/welcome`）の「はじめる」のすぐ上と、`/about` の案内の下の `region "利用状況の記録"` にそのまま出る。そこと、ログインの画面の下の 1 行から `/usage-records` が開く（`/welcome` からは、書きかけを残すため新しいタブ）。言葉を記録しない設定なら、要点からも言葉が消える。設定（`/settings`）には置かない。ログインなしで読め、いまの残し方のとおりに書いてある。
- `usage-purge`: 全体設定の「利用状況の記録」（[admin.md](./admin.md)）で決めた残し方に、`usage.purge`（1 時間ごと）がそろえる。言葉を記録しないなら、次の検索から `detail.q` が null になり、もう残っている言葉も null になる（行は残る）。保存期間を過ぎた `usage_events`・`note_views`・`user_active_days` の行は消え、`note_daily_stats`・`note_reads` は残る。
- `usage-rollup`: `usage.rollup`（10 分ごと）が「人×日」の `user_active_days` を作り直す。初めては記録を始めた日から、そのあとは昨日と今日（止まっていればその間も）。もう一度動かしても行は変わらない。
- `usage-stats`: `GET /usage/series?metric=<指標>&unit=day|week|month|fiscal_year|year`・`/usage/distribution`（`from` を付けると、読んだ回数・公開した数・使った日数での分け方をその期間で数える）・`/usage/retention`。指標の一覧は `GET /usage/metrics`。管理者のセッションと `usage:read` のトークンは 200、一般の人とほかのトークンは 403。応答に人の ID も名前も入らない。
- `usage-metrics`: `GET /usage/metrics` は指標と数え方、残っている記録のいちばん古い日（`recordedSince`）、初めてノートをほかの人に見せた日（`notesSince`）。「ノート」の画面の「全期間」は、このうち早いほうから始まる。MCP では `usage:read` のトークンにだけ、統計のツール 9 つ（`list_usage_metrics` など）が出て、同じ JSON を返す。
- `usage-people`: `GET /usage/people`（`from`・`to` は `usage-reading` と同じ）と `GET /usage/series?metric=visits`。`used` の 3 つを足すと使った人、`acts` の 1 行を足すと `people` になる。開いた回数は `usage.rollup` が `user_active_days` の `direct_visits`・`mail_visits`・`link_visits` にためる。`direct` は、前の操作から 30 分以内のものを数えない（AI のトークンでの操作と、1 分以内の操作は前の操作と見ない）。
- `web-usage-people`: 「全体」の推移の下の 3 つの欄。「この期間に、何をしたか」の 4 つを足すと登録した人になり、「使っていない」を除くと上の「使った人」になる。「何をきっかけに開いたか」は、きっかけの記録が期間の途中から始まっていれば、いつからかを示す。
- `usage-quests`: `usage.rollup` は `user_active_days.quests`・`found` も作る。同じ人が 5 分以内に続けた検索は 1 件で、最後に結果を開けば見つかった。
- `usage-reading`: `GET /usage/searches`・`/usage/reading`（`from`・`to` は任意、既定は昨日までの 28 日）と `GET /usage/series?metric=quests`。権限は `usage-stats` と同じ。言葉は返すが、だれが探したかは返さない。
- `web-usage-read`: `/admin/usage` の「読む」のタブから `/admin/usage/read`。タブを替えても期間と単位を持ち越す。「言い換えに追加」は全体設定の欄に 2 つの言葉を足した状態で開き、保存するまで効かない。保存すると「登録済み」になる。
- `usage-writing`: `GET /usage/writing`（`from`・`to` は `usage-reading` と同じ）と `GET /usage/series?metric=publishers`。`followed` は 7 日前にずらした期間で、公開の確認からの進み方・読まれ方・反応を数える。
- `web-usage-write`: 「書く」のタブから `/admin/usage/write`。公開の確認を開いて閉じ、もう一度開いて公開したノートは「開き直して公開した」に入る（7 日たつまで出ない）。
- `usage-content`: `GET /usage/content`（`from`・`to` は `usage-reading` と同じ）と `GET /usage/series?metric=reads`。公開中の公開ノートだけを、いま付いているタグで数える。読まれた数は `note_daily_stats.first_readers` の合計と合う。`compare=true` なら、すぐ前の同じ長さの期間の数が `previous` に付き、その期間の記録が 1 日でも足りなければ null。
- `web-usage-notes`: 「記事」のタブから `/admin/usage/notes`。タグの表は見出しを押すとその列の多い順になる。「推移」の列は、上の推移と同じ単位になる。
- `web-usage`: 管理画面の「利用状況」から `/admin/usage`。上の 7 日・28 日・90 日・1 年・全期間、`‹` `›`、「日付を指定」で期間を選ぶと、数字・推移・内訳がすべてその期間になる（`?days=`・`?to=`・`?from=&to=`。4 つの画面で持ち越す）。「続けて使っているか」の下だけは期間によらない。上の数字を押すと、その推移が下に出る（`?trend=`。期間を選び直しても保ち、ほかの画面へ移ると、そこにも同じ数字があれば保ち、なければはじめの数字になる。戻れば、選んだ数字に戻る）。推移の単位は、期間の長さに合うものだけを選べる（28 日なら日と週）。推移の端の週や月が、選んだ期間の外の日まで含むときは、棒が薄くなり、吹き出しと表に「選んだ期間の外も含む」と出る。前の期間との差は、その期間の記録がすべて残っているときだけ出る。記録が 1 日もない期間（記録を始めた当日を含む）では、数字の代わりに記録開始日が出る。管理者でなければ「ページが見つかりません」。

## Driving it with verify.sh

- **画面。** `SA=$($V login alice)` の Cookie を入れた playwright で、トップから記事を開く → 戻る → `/search?q=<言葉>` で探して 1 件目を開く → 戻る → Ctrl+K で探して候補を Enter で開く → Ctrl+K で探して閉じる → ない記事を開く、の順に操作する。
- **行。** `$V sql "select kind, channel, day, seconds, detail, note_id, search_id from usage_events order by created_at"` が操作の順に並び、`search_open` の `search_id` が直前の `search` の `id` と同じ。
- **トークン。** `R=$($V token bob notes:read)` で `GET /search?q=VPN` を呼ぶと `channel = api`、`detail.place = token` の行が 1 つ。
- **集計。** `$V sql "insert into pgboss.job(name) values ('usage.rollup')"` で、10 分待たずに集計のジョブを動かせる。`$V sql "select * from user_active_days"` と画面の数を突き合わせる。
- **消すところ。** `$V sql "update note_views set day = day - 100"` のように日をずらし、保存期間を 90 日にしてから、`usage.purge` を同じように動かす。

## Gotchas

- 見ていた時間は、最後の操作から 60 秒を過ぎると止まる。playwright で待つだけだと 60 秒で頭打ちになる。
- どの期間も昨日までで、今日の分は入らない。いま操作した検索を画面で確かめるには、`usage_events` の `day` を前の日にずらしてから集計を動かす。
- 同じタブで同じ条件を 30 分のうちに探し直しても、`search` は増えない。
