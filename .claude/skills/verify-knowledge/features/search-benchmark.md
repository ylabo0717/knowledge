# 公開データで検索の変更前後を比べる

検索ロジック、モデル、辞書、類似度の下限を変えたら、JaGovFaqs と MIRACL 日本語版を別々に測る。
通常の PR では `pnpm test` で採点・差分と、型番、旧版、閲覧範囲の回帰を調べる。公開データも推論サーバーも要らない。
[51 ノートの評価](./semantic-index.md) は識別子や言い換えの回帰と下限の調整に使ってきた。公開セットにも [#251](https://github.com/ylabo0717/knowledge/issues/251) で試した条件がある。調整で見た質問 ID を PR に残し、未使用の確認問題と区別する。両セットを合算して採否を決めない。

## 入力を用意する

リポジトリのルートで Node.js 26、pnpm、Python 3.12、curl を使う。初回は Hugging Face から取得する。

```bash
pnpm install --frozen-lockfile
B=scripts/search-benchmark
D="$PWD/.verify/benchmark"
python3 -m venv "$D/venv"
"$D/venv/bin/pip" install pyarrow==27.0.0
"$D/venv/bin/python" "$B/prepare.py" "$D"
python3 -B -m unittest discover -s "$B"
```

[prepare.py](../../../../scripts/search-benchmark/prepare.py) の SOURCES に取得先、版、SHA-256 がある。
再実行時も raw のファイルを照合する。検索時には加工後の入力も照合する。原文、モデル、ベクトル、作業用 DB はコミットしない。

| 入力         |  質問 |                  全問共通の検索対象 |
| ------------ | ----: | ----------------------------------: |
| faq-small    | 1,991 | 除外前の test に対応する 2,048 回答 |
| faq-large    | 1,991 |                      全 22,794 回答 |
| miracl-small |   128 |                          1,241 段落 |
| miracl-large |   860 |                          8,066 段落 |

- [JaGovFaqsRetrieval](https://huggingface.co/datasets/mteb/JaGovFaqsRetrieval)（MTEB 配布版、CC BY 4.0）は題名を FAQ に固定し、回答だけを本文にする。質問の前後の空白を除いて NFC にそろえ、200 UTF-16 コード単位超、次に異なる語が 8 個超の質問を除く。対象 ID と理由は入力 JSON の exclusions に残る。同じ質問の正解を統合する。
- [MIRACL](https://doi.org/10.1162/tacl_a_00595) は [質問・判定](https://huggingface.co/datasets/miracl/miracl)（Apache-2.0）と日本語版 Wikipedia の[本文の利用条件](https://foundation.wikimedia.org/wiki/Policy:Terms_of_Use/ja)を区別する。dev の質問と 8,354 判定を公式 TSV と照合し、元の題名と段落を使う。小規模版は `SHA-256("knowledge-v1/" + 質問ID)` の昇順で先頭 128 問を選ぶ。無関係な段落だけを検索する補助検査は、[別に測る](#答えのない候補だけのときを測る)。

いずれも正解を含むよう検索範囲を絞った Knowledge 用の値で、公式スコアや実運用の成功率には換算できない。

## 索引を作って検索する

変更前と変更後の各コミットで同じ入力を使う。次の例は全文検索。各実行で索引を作り直す。

```bash
S=apps/worker/node_modules/.bin/tsx
label=before
for set in faq-small miracl-small faq-large miracl-large
do
  "$S" "$B/search.mts" "$D/$set.json" "$D/$set-$label.json" memory fulltext || break
done
```

おすすめ検索には [実モデルの TEI](./semantic-index.md#本物のモデルruri-v3) を起動する。
PostgreSQL は pg_bigm と pgvector がある検証専用のサーバーを使う。実行ごとにデータベースを作成して削除する権限が必要。

```bash
docker compose up -d postgres
export TEST_DATABASE_URL=postgres://knowledge:knowledge@localhost:5432/postgres
export VERIFY_EMBEDDING_URL=http://localhost:18081 VERIFY_EMBEDDING_MODEL=cl-nagoya/ruri-v3-130m
export VERIFY_EMBEDDING_MODEL_REVISION=e3114c6ee10dbab8b4b235fbc6dcf9dd4d5ac1a6 VERIFY_EMBEDDING_MIN_SIMILARITY=0.82
for set in faq-small miracl-small
do
  for db in memory postgres
  do
    "$S" "$B/search.mts" "$D/$set.json" "$D/$set-$label-$db.json" "$db" hybrid || break 2
  done
  node "$B/score.mts" "$D/$set-$label-memory.json" "$D/$set-$label-postgres.json"
done
```

拡大版のおすすめ検索では set を faq-large と miracl-large に替える。両実装ともノートはメモリに置き、検索索引を切り替える。
更新日時をそろえ、入力順に ID を割り当てる。辞書の言い換えや Lindera による補完は使わない。

## 中断した計測を再開する

同じ環境変数と入力で検索コマンドをもう一度実行する。索引は作り直すが、おすすめ検索で計算済みの文書の節と質問は、保存したベクトルを使う。検索結果のファイルは、そのセットの全問が終わったときに書く。途中で止まった場合に以前の結果と取り違えないよう、計測ごとに出力名を変える。

- 保存先は `.verify/benchmark/vectors.sqlite`。別の場所を使うには、実行前に `VERIFY_EMBEDDING_CACHE` に手元の専用ディレクトリを指定する。ベクトルは公開せず、同じ保存先への書き込みは一度に一つのプロセスで行う。
- モデル名、版、次元、推論に渡した文字列が一致したときに再利用する。推論サーバーの実装、精度、入力の切り詰め方などを変えたときは、空のディレクトリを指定する。
- 推論は要求ごとに 180 秒待ち、時間切れだけ最大 2 回再試行する。開始時の接続確認は従来どおり 10 秒なので、モデルの読み込みが済んでから実行する。
- 索引は最大 50 文書ごと、検索は質問ごとに進捗を調べ、30 秒以上経過したときと完了時に件数、経過秒数、残りの見込み秒数を標準エラーに出す。見込みは各工程の平均なので、保存済みの分を読み終えると長くなることがある。

## 結果を読む

変更後は label を after に替えて同じ手順を繰り返す。次の例は JaGovFaqs の小規模版。

```bash
node "$B/score.mts" "$D/faq-small-before.json"
node "$B/score.mts" "$D/faq-small-before.json" "$D/faq-small-after.json"
node "$B/score.mts" "$D/faq-small-before-memory.json" "$D/faq-small-after-memory.json"
```

入力が異なると比較は止まる。実行ごとの commit、backend、method、settings を確認する。
metrics は質問数、1 位正解率、Hit@3、最初の正解順位の逆数の平均、正解のうち上位 3 件で拾えた割合の平均、0 件の質問数を示す。率は 0 から 1。正解が上位 3 件になければ各指標に 0 を入れる。
MIRACL は 1 位が明示的に無関係だった件数と未判定だった件数を分ける。FAQ の sameText は同文の別 ID も正解に加え、original は統合前の 1,993 問を採点する。

improved と regressed は Hit@3 が変わった質問 ID。changes は順位だけの変化も含むので、メモリ版と PostgreSQL 版で空か確かめる。
PR にはセット・範囲・方式別の結果と、悪化した質問の調査結果を示す。再集計には ID と順位が入った検索結果 JSON と Node.js だけを使う。

## 全文検索の基準値を再集計する

[保存した順位](../../../../scripts/search-benchmark/baseline/) は e205cbde610cce5986ef174eb34842c69f6004f3 のメモリ版で測った。Node.js 26.15.1、ICU 78.3 を使用した。モデル・辞書・BM25 補完は使っていない。#251 の表は意味検索または BM25 を含むため、直接比べられない。

```bash
B=scripts/search-benchmark
mkdir -p .verify/benchmark
for file in "$B"/baseline/*-fulltext.json.gz
do
  gzip -dc "$file" > .verify/benchmark/baseline.json
  node "$B/score.mts" .verify/benchmark/baseline.json
done
```

どの検索範囲でも 1 位正解率、Hit@3、MRR@3、平均 Recall@3 は 0。全文検索は空白で区切った語がすべて含まれる文書を探す。質問に空白がなければ、質問全体が一つの語になる。MIRACL は全問で候補がなく、1 位が無関係・未判定の件数もともに 0 だった。

| 入力         |  質問 | 0 件の質問 |
| ------------ | ----: | ---------: |
| faq-small    | 1,991 |      1,990 |
| faq-large    | 1,991 |      1,982 |
| miracl-small |   128 |        128 |
| miracl-large |   860 |        860 |

## おすすめ検索の基準値と比べる

同じ公開セットで、全文検索と、全文検索に意味検索を組み合わせたおすすめ検索を比べた。正解は ID で判定し、JaGovFaqs は重複する質問を統合した。全文検索の順位は上の保存済みのものと全問で一致した。次の表はおすすめ検索の結果。0 件は候補が一つも出なかった質問数。

| 入力         | 上位 3 件に正解がある質問 | 1 位正解率 |  Hit@3 |  MRR@3 | 平均 Recall@3 | 0 件 |
| ------------ | ------------------------: | ---------: | -----: | -----: | ------------: | ---: |
| faq-small    |             1,800 / 1,991 |     83.17% | 90.41% | 0.8646 |        90.41% |   42 |
| faq-large    |             1,566 / 1,991 |     61.83% | 78.65% | 0.6935 |        78.65% |   24 |
| miracl-small |                 124 / 128 |     84.38% | 96.88% | 0.8997 |        78.44% |    0 |
| miracl-large |                 798 / 860 |     76.74% | 92.79% | 0.8399 |        75.88% |    0 |

JaGovFaqs は同じ質問で対象を全回答に広げると Hit@3 が約 11.76 ポイント下がった。MIRACL は質問も増えるため、差を検索対象の拡大だけでは説明できない。MIRACL の 1 位が無関係と判定済みの質問は小規模版で 19 問、拡大版で 186 問。未判定はそれぞれ 1 問、14 問だった。

日付と期間を型番と分けて照合するようにしたとき（#252）、faq-small と faq-large を測り直した。上位 3 件に正解がある質問は、faq-small で 1,775 から 1,800、faq-large で 1,544 から 1,566 に増えた。上位 3 件から正解が外れた質問は、faq-small で `1162`、faq-large で `110` と `1162`。miracl-small は全問で順位が変わらず、miracl-large は測り直していない。

メモリ版で上記の ruri-v3-130m の版と下限 0.82 を使った。推論は CPU 版 TEI で時間切れになったため、同じ重みと tokenizer.json を使い、手元の TEI 互換サーバーで実行した。PyTorch 2.16.0+cpu、Transformers 4.57.6、float32、SDPA、最大 1,024 トークン。パディングを除く最終層の平均を L2 正規化した。推論実装による丸めの差で境界付近の順位は変わりうる。

原文とモデルを使わずに、同じ質問の順位と指標を比較するには次を実行する。

```bash
B=scripts/search-benchmark
D=.verify/benchmark
mkdir -p "$D"
for set in faq-small faq-large miracl-small miracl-large
do
  for method in fulltext hybrid
  do
    gzip -dc "$B/baseline/$set-$method.json.gz" > "$D/$set-$method.json"
  done
  node "$B/score.mts" "$D/$set-fulltext.json" "$D/$set-hybrid.json" > "$D/$set-comparison.json"
done
```

## 答えのない候補だけのときを測る

MIRACL には、質問ごとに、同じ話題で答えていないと判定した段落がある。`--irrelevant-only` を付けると、質問ごとにその段落だけの索引を作り直して検索する。答えがないので、候補が少なく 0 件の質問が多いほどよい。ただし、これだけを良くすると正しいノートも外れるので、上の通常の検索と必ず一緒に比べる。

```bash
"$S" "$B/search.mts" "$D/miracl-small.json" "$D/miracl-small-none-$label.json" memory hybrid --irrelevant-only
node -e 'const { rows } = JSON.parse(require("fs").readFileSync(process.argv[1]));
const found = rows.map((row) => row.candidates.length);
console.log({ 質問: rows.length, "0件": found.filter((n) => n === 0).length, 候補: found.reduce((a, b) => a + b, 0) });' \
  "$D/miracl-small-none-$label.json"
```

尋ねた事実の答えになり得る文字がない節を外すようにしたとき（#253）の、変更前と変更後の値。miracl-small で条件を決め、miracl-large の残りの 678 問は決めたあとの確認に使った。

| 入力                                    | 質問 | 0 件の質問 | 候補の合計（上位 20 件まで） |
| --------------------------------------- | ---: | ---------: | ---------------------------: |
| miracl-small                            |  119 |      0 → 0 |                    871 → 811 |
| miracl-large のうち miracl-small の残り |  678 |      2 → 5 |                4,806 → 4,589 |

同じ変更で、通常の検索では、faq-small・miracl-small・miracl-large のどれでも、上位 3 件か 1 位から正解が外れた質問はなかった。miracl-large の上位 3 件に入る無関係な段落は 1,224 件から 1,201 件に減り、1 位が正解の質問は 660 問から 661 問に増えた。faq-large は、この条件が付く質問が 1 問だけなので測り直していない。

効き目は小さい。日付や数字を書いた同じ話題の段落は、いまも候補に残る。次の方法はもっと減らせるが、正しいノートを落とすので使わない。

- 類似度の下限を上げるか、質問との語の重なりを求める。faq-small の正しい回答を 41 問以上失う。
- 尋ねた人や物の名前が節にあるかを確かめる。言い換え・略し方・親の見出しにだけある名前で、答えのある節が外れる。減る候補は 2 割ほど増えるだけだった。

## 上位 10 件と 20 件の再順位付けを比べる

[初回の計測結果と質問 ID](https://github.com/ylabo0717/knowledge/pull/401)。上の手順で 4 入力、Python 3.12 の仮想環境、ローカルの埋め込みサーバーと `VERIFY_EMBEDDING_*` を用意する。以下は Linux CPU 用。モデルを取得したら、推論はローカルで行う。

```bash
set -e
B=scripts/search-benchmark
D="$PWD/.verify/benchmark"
W="$D/ruri-reranker-small"
P="$D/venv/bin/python"
mkdir -p "$W"
"$P" -m pip install --index-url https://download.pytorch.org/whl/cpu torch==2.16.0+cpu
"$P" -m pip install transformers==4.57.6 sentencepiece==0.2.1 fugashi==1.5.2 unidic-lite==1.0.8
rev=d914442f30b8194ff87b9570744c561d36315320
for file in config.json spiece.model model.safetensors
do
  curl -fsSL -o "$W/$file" "https://huggingface.co/cl-nagoya/ruri-reranker-small/resolve/$rev/$file"
done
export OMP_NUM_THREADS=4 MKL_NUM_THREADS=4 OPENBLAS_NUM_THREADS=1 HF_HUB_OFFLINE=1
for set in faq-small faq-large miracl-small miracl-large
do
  out="$D/$set-rerank"
  apps/worker/node_modules/.bin/tsx "$B/search.mts" "$D/$set.json" "$out-base.json" memory hybrid --candidates
  "$P" -B "$B/rerank.py" "$D/$set.json" "$out-base.json" "$W" "$out" >"$out-timing.json"
  for k in 10 20
  do
    node "$B/score.mts" "$out-base.json" "$out-$k.json" >"$out-$k-report.json"
  done
done
```

`--candidates` と `--irrelevant-only` はおすすめ検索だけで使える。`--candidates` は通常の上位 3 件に加え、閲覧範囲・識別子などの絞り込み後に返った最大 20 件の ID を残す。モデルの 3 ファイルは読み込み前に SHA-256 で照合する。配布元の Python コードは実行しない。質問ごとに推論が失敗した場合は両条件とも元の順位に戻す。失敗した質問の ID を timing の failed に出し、異常終了するので採点に使わない。入力やモデルの読み込みに失敗した場合も処理を中止する。
