# 意味検索の索引（埋め込み）

ジョブ処理が、公開中のノートを見出しで節に分けて埋め込み、`search_embedding_chunks` に入れる。アウトボックスの配信は `note.published`・`note.visibility_changed`・`note.trashed`・`note.restored`・`note.purged` を受けるとノートを `search_embedding_pending` に予約するだけで、埋め込みは 1 分ごとの `search.embed-notes` のジョブが、ノートのいまの状態を読み直して作る。公開中の版がない（ゴミ箱・完全に消した）ノートの節は外す。世代（モデルの名前・リビジョン・次元と、書式・分け方の版）ごとに作り、新しい世代はすべてのノートを予約して作り直し、作り終えたらほかの世代の行を消す。検証のインスタンスでは、`up` が起動する偽物の TEI（`scripts/fake-tei.mts`。文字の 2-gram で決まるベクトル）で埋め込むので、意味の近さは確かめられない。意味の近さ・類似度の下限・時間は、本物のモデルの TEI につないで確かめる（下の「本物のモデル（ruri-v3）」）。探す口（`SemanticIndex.search`）は、`GET /search` のおすすめ（`match=hybrid`。[search.md](./search.md) の `search-hybrid`）が使う。

## Sub-features

- `semantic-chunks`: 公開から 1 分ほどで、ノートの公開中の版の節が `search_embedding_chunks` に入る。書き出し（最初の見出しより前。`anchor` が空）と見出しごとに 1 行で、`revision` は `search_documents.revision` と同じ、`start`・`end` は原文の範囲（見出しの行は含まない）、`vector_dims(embedding)` は 512。下書きだけのノートは入らない。
- `semantic-republish`: 見出しを変えて公開し直すと、そのノートの節が新しい版の節に丸ごと入れ替わる（古い版・古いアンカーの行は残らない）。配ってから埋め込むまでの間は `search_documents.revision` と節の `revision` が違い、意味検索はその節を使わない。
- `semantic-visibility`: 非公開にしても節は残る（意味検索は `search_documents` の公開範囲の列で、全文検索と同じく絞る）。公開に戻すと、そのまま使える。
- `semantic-trash`: ゴミ箱に移すと、そのノートの節が消える。戻すと公開中の版の節がまた入る。完全に消しても消える（`note.purged` で予約し、ノートがないのを見て外す）。
- `semantic-generation`: `search_embedding_generations` に今の世代（`fake-bigram@1/512/f2/c2`）の行があり、作り始めたときに索引にあったノート（`search_embedding_pending.initial` が true の予約）を作り終えると `built_at` が入る。作っている間に公開したノートの予約は待たない。ジョブ処理を別の `EMBEDDING_MODEL_REVISION` で起動し直すと新しい世代ができ、すべての公開中のノートを予約して作り直し、作り終えると前の世代の行と節が消える。
- `semantic-note-failure`: 1 つのノートだけ埋め込みに失敗しても、ほかのノートの節は同じ回にできる。失敗した予約の `attempts` が増え、`next_attempt_at` が 1・2・4・8 分後になり、`last_error` は分類だけ（`EmbeddingError HTTP_413`）。5 回目で `quarantined_at` が入り、自動では試さない。公開し直すと予約し直し、失敗と隔離が消える。隔離した初期構築の対象が、索引のノートの 10%（少なくとも 1 件）までなら `built_at` が入り、超えていれば空のまま（状態は `tooManyQuarantined`）。
- `semantic-retry`: 隔離したノートを管理の API か画面で 1 件ずつ再実行すると、次の回にそのノートだけを作る（偽物の TEI のログの `documents` がそのノートの節の数だけ）。状態の見方は [admin.md](./admin.md) の `admin-semantic-index`。
- `semantic-outage`: TEI 全体が止まっている間は、1 回のジョブで 2 度（1 つ目のノートと短い入力）だけ呼んでやめる。`attempts` は増えず、隔離しない。おすすめの検索は全文検索だけで返す（[search.md](./search.md) の `search-hybrid-fallback`）。
- `semantic-attachments`: 公開中の版が使う添付ファイル（docx・pptx・PDF・HTML・テキスト）の文字も、読み終えてから 1 分ほどで節になり `search_attachment_chunks` に入る（`search.embed-attachments` のジョブ。見出しの行ごと、長ければ 300 文字ごと、1 ファイル 200 個まで）。CSV・TSV は `search_attachment_embeddings` に行ができるだけで、節は 0 行。ノートを公開し直しても `embedded_at` は変わらない（作り直さない）。失敗は `attempts`・`next_attempt_at`・`last_error` に入り、隔離はない。
- `semantic-disabled`: 意味検索を設定していなければ（`VERIFY_EMBEDDING_URL= $V up`）、ジョブは何もしない（予約は残る）。全文検索の索引はそのまま作られる。
- `semantic-logs`: API・ジョブ処理・偽物の TEI のログに、本文と検索語が出ない（偽物の TEI は要求ごとに `{"embed":{"queries":<検索語の数>,"documents":<節の数>}}` だけ）。

## How to get to it (user POV)

- 利用者は直接触らない。ノートを公開・非公開・ゴミ箱・復帰すると、ジョブ処理が追いかける。
- 運用する人は TEI を用意して 管理画面の「全体設定」の「意味検索」で決める（環境変数でもよい。deploy/README.md の「意味検索」）。

## Driving it with verify.sh

Preconditions:

- `$V doctor` がすべて `ok`（「偽物の TEI が POST /embed にベクトルを返す」と、`search.embed-notes` などの定期実行）。

節の行はこの SQL で見る（`range_text` は原文の範囲の文字。索引が前の版のままなら、ずれた文字になる）。

```bash
CH='select c.note_id, c.revision, c.idx, c.anchor, c.start, c."end", vector_dims(c.embedding) as dims, d.revision as doc_revision, d.visibility, substr(d.body, c.start + 1, c."end" - c.start) as range_text from search_embedding_chunks c left join search_documents d using (note_id) order by c.note_id, c.idx'
```

- **公開する。** `A=$($V token alice notes:write notes:read)`。`{"title":"CSV取込で先頭ゼロが消える問題の対処法","markdown":"装置番号を取り込むときの注意。\n\n# 原因\n\n表計算ソフトが数値として読み、先頭の0を落とす。\n\n## 確かめ方\n\n取込前後で桁数を比べる。\n\n# 対処\n\n列を文字列として読む設定にする。"}` を `POST /notes` で作り、`POST /notes/<id>/publish`（`if-match: "0"`）。2 分待って `$V sql "$CH"` が 4 行（`idx` 0〜3、`anchor` は空・`原因`・`確かめ方`・`対処`、`range_text` は各節の本文、`dims` 512、`revision` と `doc_revision` が 1）。`$V sql "select count(*) from search_embedding_pending"` が 0。`grep '件のノートの埋め込みを作った' .verify/run/worker.log`。
- **見出しを変えて公開し直す。** `PATCH /notes/<id>`（`if-match: "0"`）で本文を `"装置番号を取り込むときの注意。\n\n# 起きること\n\n表計算ソフトが数値として読み、先頭の0を落とす。\n\n# 直し方\n\n列を文字列として読む設定にする。"` にして公開する（`if-match: "1"`、`publishedRevision: 2`）。配ったすぐあとは `revision` 1 と `doc_revision` 2 が並ぶ（意味検索は使わない）。さらに 1 分待つと 3 行（`anchor` は空・`起きること`・`直し方`、`revision` 2）で、版 1 の行は残らない。
- **非公開にする・戻す。** `PUT /notes/<id>/visibility` に `{"visibility":"private","publishedRevision":1}`。2 分待っても節は 3 行のままで、`visibility` が `private`。`{"visibility":"public","publishedRevision":1}` で戻すと `public`。
- **ゴミ箱に移す・戻す。** `DELETE /notes/<id>`。2 分待つと、そのノートの節が 0 行。`POST /notes/<id>/restore` で戻して 2 分待つと、版 2 の 3 行がまた入る。
- **完全に消す。** もう一度 `DELETE` し、節が 0 行になってから [visibility-trash.md](./visibility-trash.md) の「完全に消す」の手順（`purge_after` を過去にして `notes.purge-trash` を `send`）。`note.purged` が配られたあと、`search_embedding_pending` にそのノートが残らず、節も 0 行。
- **世代を変える。** ジョブ処理を止め（`kill -TERM -"$(cat .verify/run/worker.pid)"`）、`verify.sh` の `up` と同じコマンドで `EMBEDDING_MODEL_REVISION=2` にして起動し直す。次の回に `search_embedding_generations` に `fake-bigram@2/512/f2/c2`（`built_at` は空）が足され、公開中のノートがすべて予約される。作り終えると `built_at` が入り、`fake-bigram@1/…` の行と、その世代の節が消える。
- **1 つのノートだけ失敗させる。** 偽物の TEI を止め（`kill -TERM -"$(cat .verify/run/tei.pid)"`）、`apps/worker/node_modules/.bin/tsx .claude/skills/verify-knowledge/scripts/fake-tei.mts 18080 埋め込めない言葉` で起動し直す（ポートは `VERIFY_TEI_PORT`）。本文に「埋め込めない言葉」を含むノートと、ふつうのノートを公開して 2 分待つ。ふつうのノートの節はでき、`$V sql "select note_id, initial, attempts, next_attempt_at, last_error, quarantined_at from search_embedding_pending"` に失敗した 1 行（`attempts` 1、`EmbeddingError HTTP_413`）。`grep 'の埋め込みに失敗した' .verify/run/worker.log`。`$V sql "update search_embedding_pending set attempts = 4, next_attempt_at = now() where attempts > 0"` で次の失敗を 5 回目にすると、1 分後に隔離される。
- **1 件ずつ再実行する。** 偽物の TEI を断る文字なしで起動し直し、管理者で `/admin/deliveries` の「意味検索」の表の「再実行」を押す。1 分後に予約が消え、そのノートの節ができる。
- **使い始めないところまで失敗させる。** 断る文字を渡した TEI のまま、その文字を含むノートを 2 件公開して（全文検索の索引のノートが 20 件より少ないとき）ジョブ処理を別の `EMBEDDING_MODEL_REVISION` で起動し直す。1 回目の失敗のあと、上の update で 5 回目にすると 2 件とも隔離され、`search_embedding_generations` の新しい世代の `built_at` は空のまま、ログに「隔離したノートが多いので、意味検索の索引を使い始めない」。1 件を再実行して作れれば `built_at` が入る。管理の API と画面で見るなら、API も同じ `EMBEDDING_MODEL_REVISION` で起動し直す（API は自分の設定のモデルの世代を見る）。
- **推論サーバー全体を止める。** 偽物の TEI を止めてノートを公開する。2 分待っても `attempts` は 0 のままで、起動し直すと次の回に節ができる。
- **埋め込みを作らない。** `VERIFY_EMBEDDING_URL= $V up` で起動する。ノートを公開すると `search_documents` には入り、`search_embedding_pending` に予約が残ったまま、節は増えない。

## Gotchas

- 予約はイベントの配信（1 秒おき）、埋め込みは `search.embed-notes`（1 分ごと）なので、操作から節が変わるまでは最長で 1 分ほど。
- 偽物の TEI のベクトルは文字の 2-gram の重なりで決まる。言い換え（「先頭の0が消える」と「桁数が短くなった」）の近さは確かめられない。本物のモデルでの照合と評価は下の「本物のモデル（ruri-v3）」。
- `range_text` は `search_documents` のいまの本文から切り出すので、節が前の版のまま（配ったあと、埋め込む前）だと、ずれた文字になる。
- ジョブ処理を起動し直したら、`.verify/run/worker.pid` を新しいプロセスグループの番号に書き換える（`down` がそれを止める）。対話のシェルで `setsid … &` とすると setsid がフォークして `$!` がグループの番号にならないので、`ps -eo pid,pgid,cmd | grep src/main.ts` で確かめて書く。
- 世代の切り替えは、ノートが少なければ 1 回のジョブで作り終えるので、作っている途中（新しい世代の `built_at` が空で、前の世代の行も残っている）は見えないことがある。ログの「件のノートの埋め込みを作った」の数が公開中のノートの数になる。

## 本物のモデル（ruri-v3）

検索の変更前後を比べるときは、下の固定セットで回帰を確かめたうえで、[公開データの検索ベンチマーク](./search-benchmark.md) を実行する。

本番と同じ TEI と cl-nagoya/ruri-v3-130m（deploy/README.md の「意味検索」）を動かして、検証のインスタンスの API とジョブ処理をつなぐ。どれも CI では走らせない（モデルと TEI が要る）。モデルを替えるときは、下と同じに比べて値を決め直す。

いまの値は、2026-12 に評価セット（記事 51 件、言い換えの質問 30・同じ言葉の質問 11・識別子の質問 7・正解のない質問 10）で決めた。類似度の分かれ方はモデルで違い、ruri-v3 では正解の節が 0.79〜0.95、正解のない質問で一番近い節が 0.77〜0.85 で重なる。

| 探し方       | 言い換えの正解が上位 3 件に入る | 正解のない質問で何か出る |
| ------------ | ------------------------------- | ------------------------ |
| 全文検索だけ | 0 / 30                          | —                        |
| 全文と辞書   | 2 / 30                          | —                        |
| 下限 0.3     | —                               | 9 / 10                   |
| 下限 0.82    | 29 / 30                         | 2 / 10                   |
| 下限 0.84    | 26 / 30                         | 1 / 10                   |

- **下限は 0.82。** 0.84 より言い換えの正解が多く、全文検索だけで上位 3 件にあった正解を押し出したものもなかった
- **RRF の定数は 60。** 10 と 60 で上位 3 件が変わらなかった
- **ノートの節は 800 文字まで。** 550・800・1100 文字で一貫した差がなかった
- **添付ファイルの節は 300 文字まで。** 記事を 13 のファイルにまとめて比べると、正解のファイルが上位 3 件に入った質問は、800 文字で 24、400 文字で 27、300 文字で 29、200 文字で 29（どれも 30 のうち）。正解のない質問で何か出たものは、200 文字だけが 1 つ多かった

- **TEI を起動する。** deploy/README.md の `docker run` を、ポートだけ変えて（例 `-p 127.0.0.1:18081:80`）動かす。モデルを取得済みなら `-v <モデルのディレクトリ>:/model:ro --model-id /model`。`--max-batch-tokens 1024` を付けるので、ログに `Ready` が出るまで数秒、メモリーは約 0.9 GB（付けないと約 80 秒、9〜11 GB）。
- **クラウドのコンテナで起動する。** リポジトリのルートで、モデルを手元に取得してから渡す（約 530 MB。続けて何度も取ると 429 で断られるので、要るファイルだけを取る）。`safetensors` しかないので、ログに `Could not start ORT backend` が出るが、そのあと `Ready` になれば使える。

  ```bash
  (
    set -e # 取得か照合に失敗したら、起動しない
    REV=e3114c6ee10dbab8b4b235fbc6dcf9dd4d5ac1a6 M=$HOME/models/ruri-v3-130m; mkdir -p "$M/1_Pooling"
    for f in 1_Pooling/config.json config.json config_sentence_transformers.json model.safetensors modules.json \
      sentence_bert_config.json special_tokens_map.json tokenizer.json tokenizer.model tokenizer_config.json; do
      curl -fsSL --retry 3 -o "$M/$f" "https://huggingface.co/cl-nagoya/ruri-v3-130m/resolve/$REV/$f"
    done
    echo "1c342581efc23d0b50b92fb11ac1eeb02719691bcc59bdc0dc0b09a36b4fc6d1  $M/model.safetensors" | sha256sum -c
    docker run -d --name tei-ruri -p 127.0.0.1:18081:80 -v "$M:/model:ro" \
      "$(grep -o 'ghcr.io/huggingface/text-embeddings-inference:[^ ]*' deploy/README.md | head -1)" \
      --model-id /model --max-batch-tokens 1024 --json-output
  )
  ```

- **添付ファイルの当たり方。** 評価セットの記事を 4 件ずつファイルにまとめて探す。docx・PDF・pptx・HTML・txt と CSV・記録のファイルを作り、1 件ずつノートに付けて公開し、`search_attachment_chunks` が増えなくなってから 58 個の質問をおすすめで探す。2026-12 には、言い換えの質問 30 個のうち、正解のファイルが先頭のものが 26、上位 3 件のものが 30。
- **つなぐ。** `up` から `down` まで、どのコマンドにも同じ値を付ける。偽物の TEI は起動せず、`doctor` は「TEI（…）が POST /embed にベクトルを返す」を確かめる。

  ```bash
  export VERIFY_EMBEDDING_URL=http://localhost:18081 VERIFY_EMBEDDING_MODEL=cl-nagoya/ruri-v3-130m \
    VERIFY_EMBEDDING_MODEL_REVISION=e3114c6ee10dbab8b4b235fbc6dcf9dd4d5ac1a6 VERIFY_EMBEDDING_MIN_SIMILARITY=0.82
  $V up
  ```

- **照合（`scripts/semantic/tei-match.py`）。** 固定の 8 件の入力（「検索クエリ: 」「検索文書: 」付き、約 420 トークンの長い節を含む）を、TEI と Sentence Transformers（CPU）で埋め込み、入力ごとのコサイン類似度を表にする。どれかが 0.999 未満なら終了コード 1。対照として、違う入力どうしの類似度の最大も出す（照合が何でも 1 にならないことの確かめ）。2026-12 には最小 1 − 8×10⁻⁸、対照 0.925。Python 3.10 以上の venv に `pip install torch sentence-transformers`（PyPI の torch は Linux では CUDA 付きで約 3 GB を取るが、CPU で動く）。

  ```bash
  python tei-match.py --tei http://localhost:18081 --model cl-nagoya/ruri-v3-130m --revision e3114c6ee10dbab8b4b235fbc6dcf9dd4d5ac1a6
  ```

- **評価（`scripts/semantic/eval.mts` と `eval-set.json`）。** `up` のすぐあと（DB が空）に、リポジトリのルートで `apps/worker/node_modules/.bin/tsx .claude/skills/verify-knowledge/scripts/semantic/eval.mts <出力先>`。評価セットの記事 51 件を `eval-writer` のトークンで公開し、alice（管理者）のセッションで辞書 8 組を登録して、索引ができるのを待ち（3 分ほど）、質問 58 件を全文のみ（`match=all`）・全文＋辞書（全文のみの一覧に、最初の言い換えの提案の関連候補を重ならない分だけ足す）・おすすめ（`match=hybrid`）で探す。`<出力先>/eval.md` に、上位 3 件の正解・新たに見つけた正解と押し出した正解・識別子の先頭正解率・正解なしでの誤表示、ノートごとの一番近い節の類似度（DB で読む）、類似度の下限と RRF の定数を変えたときの並び（全文のみの並びと類似度から作り直す。いまの値で作り直した並びが API と同じかも数える）を書く。同じ出力先で走らせ直すと、`eval-ids.json` の記事を使う。
- **時間（`scripts/semantic/latency.mts`）。** 評価のあとに `latency.mts <出力先> [--chunks <数>] [--concurrency 1,4]`。すべての語とおすすめを、同時に送る数ごとに 5 回交互に送って、回ごとの p50・p95 の中央値と幅、失敗の数、全文検索だけに切り替えた数と、TEI だけの推論の時間を書く。`--chunks` は評価セットの記事に乱数のベクトルの節を足して全件比較の時間を見る（終わったら消す）。測っている間は `docker stats` で TEI と PostgreSQL の CPU を見て、何が時間を決めているかを確かめる（2026-12 の 4 コアでは TEI の推論）。
- **障害。** `docker pause <TEI>` で TEI を止めると（応答しない）、おすすめの検索は約 1.01 秒で `semanticSearch: unavailable` と全文検索の結果を返し、API のログに「検索語を埋め込めなかったので…」（検索語は含まない）。`docker unpause` で戻る。

Gotchas:

- 評価の数は作った評価セットのもので、実際に使う本文と検索語の分かれ方とは違う。下限はモデルで違うので、モデルかリビジョンを替えたら評価をやり直す。
- 本物の TEI では `VERIFY_EMBEDDING_MIN_SIMILARITY` を省くと `up` が断る（偽物の 0.3 を本物に使わない）。
- `eval.mts` と `latency.mts` は DB を `docker exec <プロジェクト>-postgres-1 psql` で読むので、`VERIFY_PROJECT` を変えたら同じ値を付ける。
