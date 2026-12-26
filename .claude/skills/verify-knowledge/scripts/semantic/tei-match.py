"""TEI と Sentence Transformers の埋め込みの照合。

同じ固定の入力（「検索クエリ: 」と「検索文書: 」を付けたもの）を、TEI の POST /embed（アプリと同じく normalize と truncate を頼む）と、
Sentence Transformers（モデルの modules.json の Transformer と平均プーリング）で埋め込み、入力ごとにコサイン類似度を比べる。
プーリング（平均）と正規化、トークナイザーが TEI でも Sentence Transformers と同じかを確かめる。どれかが下限（既定 0.999）を下回れば終了コード 1。
CI では走らせない（モデルと TEI が要る）。走らせ方は features/semantic-index.md の「本物のモデル」。

  python tei-match.py --tei http://localhost:18081 --model <モデルのディレクトリか cl-nagoya/ruri-v3-130m> [--revision <コミット>]
"""

import argparse
import json
import sys
import urllib.request

import numpy as np
from sentence_transformers import SentenceTransformer

# 固定の入力。アプリと同じプレフィックスを 1 回だけ付ける（packages/core の embedding.ts）。
# 短い検索語、識別子、題と見出しの階層を付けた節、全角と半角の混ざった節、長い節（約 800 文字。節の長さの上限）を含める
LONG_SECTION = (
    "装置番号は 5 桁の文字列で、先頭が 0 の番号もある。表計算ソフトで CSV を開くと数値として読まれ、先頭の 0 が落ちて桁数が短くなる。"
    "取込の前に列の書式を文字列にし、取り込んだあとは桁数を数えて 5 桁でない行を一覧にする。"
) * 6
INPUTS = [
    "検索クエリ: 装置番号の桁数が短くなった",
    "検索クエリ: 先頭の0が消える",
    "検索クエリ: ERR_42 二重に処理したくない",
    "検索クエリ: ERR_42",
    "検索文書: CSV取込時に先頭ゼロが消失する問題の対処法\n原因\n表計算ソフトが装置番号を数値として読み、先頭の0を落とす。",
    "検索文書: ERR_42 二重送信エラーの対処\n対処 > 再送するとき\n同じ要求を 2 回処理しないように、要求ごとに冪等キー（Idempotency-Key）を付けて送る。",
    "検索文書: 社内ツール v1.2 リリースノート\nＶＰＮ 接続の改善と、PDF の書き出しの不具合の修正。",
    f"検索文書: CSV取込の注意\n{LONG_SECTION}",
]


def tei_embed(url: str, inputs: list[str]) -> np.ndarray:
    request = urllib.request.Request(
        f"{url.rstrip('/')}/embed",
        data=json.dumps({"inputs": inputs, "normalize": True, "truncate": True}).encode(),
        headers={"content-type": "application/json"},
    )
    with urllib.request.urlopen(request, timeout=120) as response:
        return np.asarray(json.load(response), dtype=np.float64)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--tei", required=True, help="TEI の起点の URL（例 http://localhost:18081）")
    parser.add_argument("--model", required=True, help="モデルのディレクトリか Hugging Face のモデルの ID")
    parser.add_argument("--revision", default=None, help="モデルの ID を渡したときのコミット")
    parser.add_argument("--min", type=float, default=0.999, help="コサイン類似度の下限")
    args = parser.parse_args()

    model = SentenceTransformer(args.model, revision=args.revision, device="cpu")
    reference = model.encode(INPUTS, convert_to_numpy=True, normalize_embeddings=False).astype(np.float64)
    served = tei_embed(args.tei, INPUTS)
    if served.shape != reference.shape:
        print(f"次元が違う: TEI {served.shape}、Sentence Transformers {reference.shape}")
        return 1

    reference_norm = reference / np.linalg.norm(reference, axis=1, keepdims=True)
    cosines = np.sum(reference_norm * served, axis=1)
    norms = np.linalg.norm(served, axis=1)
    tokens = [len(model.tokenizer(text)["input_ids"]) for text in INPUTS]
    # 対照: 違う入力どうし（TEI の i と Sentence Transformers の j）の類似度。照合が何でも 1 にならないことを示す
    cross = served @ reference_norm.T
    control = cross[~np.eye(len(INPUTS), dtype=bool)].max()
    print("| # | 入力の書き出し | トークン数 | コサイン類似度 | 1 − 類似度 | TEI のノルム |")
    print("| - | - | - | - | - | - |")
    for i, text in enumerate(INPUTS):
        head = text.replace("\n", " / ")[:24]
        print(
            f"| {i + 1} | {head} | {tokens[i]} | {cosines[i]:.6f} | {1 - cosines[i]:.1e} | {norms[i]:.6f} |"
        )
    print(
        f"\n最小 {cosines.min():.6f}（下限 {args.min}）、次元 {served.shape[1]}、入力 {len(INPUTS)} 件。"
        f"対照（違う入力どうしの最大）{control:.6f}"
    )
    return 0 if cosines.min() >= args.min else 1


if __name__ == "__main__":
    sys.exit(main())
