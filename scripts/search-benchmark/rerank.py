"""公開データの検索結果だけを手元で再順位付けする。採点は score.mts で行う。"""

import json
import math
import subprocess
import sys
from hashlib import sha256
from pathlib import Path
from time import perf_counter

MODEL = "cl-nagoya/ruri-reranker-small"
REVISION = "d914442f30b8194ff87b9570744c561d36315320"
FILES = {
    "config.json": "8a5a48770a15102778124429546e67c39fd310b11565a20a93022cb9ca918a55",
    "spiece.model": "bcfafc8c0662d9c8f39621a64c74260f2ad120310c8dd24886de2dddaf599b4e",
    "model.safetensors": "32e0e3c2fe9ec213f127af5e4d4dfe3873d0ed879df9d8ef042da0329a4f4bad",
}
DEPTHS = (10, 20)


def local_model(directory):
    # 通常のテストにはモデルも推論ライブラリも不要。配布元の Python コードは読み込まない。
    import torch
    from transformers import BertJapaneseTokenizer, DistilBertForSequenceClassification

    for name, expected in FILES.items():
        if sha256((directory / name).read_bytes()).hexdigest() != expected:
            raise ValueError(f"SHA-256 が一致しません: {name}")
    tokenizer = BertJapaneseTokenizer(
        vocab_file=None, spm_file=str(directory / "spiece.model"),
        do_lower_case=True, word_tokenizer_type="mecab",
        mecab_kwargs={"mecab_dic": "unidic_lite"}, subword_tokenizer_type="sentencepiece",
        pad_token="<pad>", unk_token="<unk>",
    )
    model = DistilBertForSequenceClassification.from_pretrained(
        directory, local_files_only=True, use_safetensors=True, output_hidden_states=False
    ).eval()

    @torch.inference_mode()
    def score(query, texts):
        # 長い回答に合わせて全件を埋めないよう、長さが近いものをまとめる。
        order = sorted(range(len(texts)), key=lambda i: len(texts[i]))
        values = [0.0] * len(texts)
        for start in range(0, len(order), 4):
            batch = order[start:start + 4]
            inputs = tokenizer([query] * len(batch), [texts[i] for i in batch],
                               padding=True, truncation="only_second", max_length=512,
                               return_token_type_ids=False, return_tensors="pt")
            for i, value in zip(batch, model(**inputs).logits.flatten().tolist(), strict=True):
                values[i] = value
        return values

    return score


def measure(score, query, docs):
    # 10 件目で区切り、同じ点数を使って両方の深さを比較する。失敗時に部分的な並べ替えはしない。
    values, elapsed = [], {}
    start = perf_counter()
    for depth in DEPTHS:
        batch = docs[len(values):depth]
        if batch:
            try:
                part = score(query, batch)
                if len(part) != len(batch) or not all(map(math.isfinite, part)):
                    return None, {}
            except (RuntimeError, ValueError, OSError):
                return None, {}
            values.extend(part)
        elapsed[depth] = perf_counter() - start
    return values, elapsed


def rank(ids, scores, depth):
    if scores is None:
        return ids[:3]
    # 同点なら元の順位を保つ。正解 ID は並べ替えに渡さない。
    order = sorted(range(min(depth, len(ids))), key=lambda i: -scores[i])
    return [ids[i] for i in order[:3]]


def evaluate(data, run, score):
    texts = {doc["id"]: doc["title"] + "\n" + doc["text"] for doc in data["documents"]}
    queries = {q["id"]: q["text"] for q in data["queries"]}
    answers, failures = {}, []
    elapsed = {k: [] for k in DEPTHS}
    for n, row in enumerate(run["rows"], 1):
        qid, ids = row["id"], row["candidates"]
        if (len(ids) > max(DEPTHS) or len(set(ids)) != len(ids) or ids[:3] != row["top"]
                or qid not in queries or queries[qid] in answers or not set(ids) <= texts.keys()):
            raise ValueError(f"候補が不正です: {qid}")
        query = queries[qid]
        values, times = measure(score, query, [texts[x] for x in ids])
        if values is None:
            failures.append(qid)
        for depth, seconds in times.items():
            elapsed[depth].append(seconds)
        answers[query] = {k: rank(ids, values, k) for k in DEPTHS}
        if n % 50 == 0:
            print(f"{n}/{len(queries)} 失敗 {len(failures)}", file=sys.stderr, flush=True)
    if len(answers) != len(queries):
        raise ValueError("質問数が合いません")

    results = {}
    for k in DEPTHS:
        settings = dict(run["settings"], reranker=MODEL, rerankerRevision=REVISION,
                        depth=k, fallback=len(failures))
        result = dict(run, method="rerank", settings=settings)
        # 統合前の質問は ID が異なっても同じ質問文で検索した結果を使う。
        for source, target in [("queries", "rows"), ("originalQueries", "originalRows")]:
            if target not in run:
                continue
            by_id = {q["id"]: q["text"] for q in data[source]}
            result[target] = []
            for row in run[target]:
                updated = dict(row, top=answers[by_id[row["id"]]][k])
                updated.pop("candidates", None)
                result[target].append(updated)
        results[k] = result
    return results, failures, elapsed


def main(dataset, baseline, directory, output):
    data = json.loads(dataset.read_bytes())
    run = json.loads(baseline.read_bytes())
    raw = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode()
    if run["method"] != "hybrid" or sha256(raw).hexdigest() != run["inputHash"]:
        raise ValueError("おすすめ検索と同じ入力を指定してください")
    results, failures, elapsed = evaluate(data, run, local_model(directory))
    for k, result in results.items():
        result["settings"]["retrievalCommit"] = run["commit"]
        result["commit"] = subprocess.check_output(["git", "rev-parse", "HEAD"], text=True).strip()
        Path(f"{output}-{k}.json").write_text(json.dumps(result), encoding="utf8")
    print(json.dumps({"failed": failures, "seconds": elapsed}))
    if failures:
        raise SystemExit("推論失敗のため元の順位を含みます。計測結果に使わないでください")


if __name__ == "__main__":
    main(*map(Path, sys.argv[1:]))
