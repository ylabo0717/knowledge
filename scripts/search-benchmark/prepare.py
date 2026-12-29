"""固定版の公開データを照合し、検索ベンチマーク用の JSON を作る。"""

import json
import subprocess
import sys
import unicodedata
from collections import Counter
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory

HF = "https://huggingface.co/datasets"
# MTEB JaGovFaqsRetrieval (CC BY 4.0)。回答の本文だけを FAQ という題のノートにする。
FAQ = f"{HF}/mteb/JaGovFaqsRetrieval/resolve/0726b2af53c907628067871e2e7c84e0d8e099c2"
# MIRACL (Zhang et al., https://doi.org/10.1162/tacl_a_00595)。質問・判定は Apache-2.0。
# 本文は日本語版 Wikipedia の各執筆者による。再配布には Wikipedia の利用条件が別途適用される。
MIRACL = f"{HF}/miracl/miracl/resolve"
JA = f"{MIRACL}/5be20db9509754dadad47689368639fcec739c00/miracl-v1.0-ja"
SOURCES = {
    "corpus.parquet": (f"{FAQ}/corpus/test-00000-of-00001.parquet",
                       "adfb0603381ce9e04e2dcb15561f4ae2ba371170ab07848cda0db42d2ea3425b"),
    "queries.parquet": (f"{FAQ}/queries/test-00000-of-00001.parquet",
                        "70d8af556ba8715fc0f30ef9201e5bfae1ce540ea0829643b0ca5fa5b933255a"),
    "qrels.parquet": (f"{FAQ}/qrels/test-00000-of-00001.parquet",
                      "11e158ddda25162bc9f40d23ebee1c375dfac4796665bbc3b7b13cd75ad72a84"),
    "topics.tsv": (f"{JA}/topics/topics.miracl-v1.0-ja-dev.tsv",
                   "1904b9bf0fc52e1b684daa7539b2bcfdd90122e603ffbcf6b5065a0e210525b0"),
    "qrels.tsv": (f"{JA}/qrels/qrels.miracl-v1.0-ja-dev.tsv",
                  "1e2a60ba96b889bd076adea950e7e83a2d083f671955a5ab3e9bdc332b492e5f"),
    "miracl.parquet": (f"{MIRACL}/ad2acf33f265b8fba92e5096c9d2cf569a82b067/ja/dev/0000.parquet",
                       "b834b6e35e7c209ddf953ee26040931f61e514dcea5bdebf57ebf0fdd8f458c6"),
}


def fetch(raw, name):
    url, expected = SOURCES[name]
    path = raw / name
    # 再試行で途中の内容が混ざらず、中断しても検証済みのファイルだけが残るようにする。
    with TemporaryDirectory(dir=raw) as tmp:
        source = path
        if not path.exists():
            source = Path(tmp, name)
            subprocess.run([
                "curl", "-fsSL", "--connect-timeout", "30", "--max-time", "300",
                "--retry", "3", "--output", source, url,
            ], check=True)
        if sha256(source.read_bytes()).hexdigest() != expected:
            raise ValueError(f"SHA-256 が一致しません: {name}")
        if source != path:
            source.replace(path)


def unique(pairs):
    values = {}
    for key, value in pairs:
        if not key or key in values:
            raise ValueError(f"ID の欠落または重複: {key}")
        values[key] = value
    return values


def judgements(rows):
    def pairs():
        for qid, docid, score in rows:
            if not qid or not docid or score not in ("1", "0"):
                raise ValueError(f"判定が不正です: {qid}, {docid}, {score}")
            yield (qid, docid), score

    return unique(pairs())


def parquet(path):
    import pyarrow.parquet as pq
    return pq.read_table(path).to_pylist()


def filter_faq(questions, answers):
    # knowledge-v1 の母数を固定する。現行 API の入力上限を変えても対象は変えない。
    merged, originals, excluded = {}, [], []
    for qid, raw in questions.items():
        text = unicodedata.normalize("NFC", raw.strip())
        if len(text.encode("utf-16-le")) > 2 * 200:
            excluded.append(dict(id=qid, reason="length"))
        elif len(set(text.lower().split())) > 8:
            excluded.append(dict(id=qid, reason="terms"))
        else:
            query = dict(id=qid, text=text, relevant=[answers[qid]], irrelevant=[])
            originals.append(query)
            merged.setdefault(text, {**query, "relevant": []})["relevant"].append(answers[qid])
    return list(merged.values()), originals, excluded


def faq(raw):
    docs = unique((r["_id"], dict(id=r["_id"], title="FAQ", text=r["text"]))
                  for r in parquet(raw / "corpus.parquet"))
    questions = unique((r["_id"], r["text"]) for r in parquet(raw / "queries.parquet"))
    answers = unique((r["query-id"], r["corpus-id"]) for r in parquet(raw / "qrels.parquet")
                     if r["score"] == 1)
    selected = set(answers.values())
    if (len(docs) != 22794 or len(questions) != 2048 or questions.keys() != answers.keys()
            or len(selected) != 2048 or not selected <= docs.keys()):
        raise ValueError("JaGovFaqs の件数または ID が一致しません")
    queries, originals, excluded = filter_faq(questions, answers)
    if len(queries) != 1991 or Counter(r["reason"] for r in excluded) != {"length": 54, "terms": 1}:
        raise ValueError("JaGovFaqs の抽出結果が一致しません")
    for scope in ("small", "large"):
        documents = [d for key, d in docs.items() if scope == "large" or key in selected]
        yield dict(dataset="faq", scope=scope, documents=documents, queries=queries,
                   originalQueries=originals, exclusions=excluded)


def tsv(path):
    for line in path.read_text(encoding="utf-8").splitlines():
        yield line.split("\t")


def miracl(raw):
    topics = unique(tsv(raw / "topics.tsv"))
    expected = judgements((q, d, score) for q, _, d, score in tsv(raw / "qrels.tsv"))
    rows = unique((r["query_id"], r) for r in parquet(raw / "miracl.parquet"))
    if len(topics) != 860 or {q: r["query"] for q, r in rows.items()} != topics:
        raise ValueError("MIRACL の質問が一致しません")

    docs, labels, queries = {}, [], []
    for qid in sorted(rows, key=lambda q: sha256(f"knowledge-v1/{q}".encode()).digest()):
        query = dict(id=qid, text=topics[qid], relevant=[], irrelevant=[])
        for field, key, score in [("positive_passages", "relevant", "1"),
                                  ("negative_passages", "irrelevant", "0")]:
            for passage in rows[qid][field]:
                docid = passage["docid"]
                doc = dict(id=docid, title=passage["title"], text=passage["text"])
                if docs.setdefault(docid, doc) != doc:
                    raise ValueError(f"MIRACL の同じ ID に異なる段落があります: {docid}")
                labels.append((qid, docid, score))
                query[key].append(docid)
        if not query["relevant"]:
            raise ValueError(f"MIRACL に正解がありません: {qid}")
        queries.append(query)
    if len(expected) != 8354 or judgements(labels) != expected:
        raise ValueError("MIRACL の判定が一致しません")

    for scope, subset, count in [("small", queries[:128], 1241), ("large", queries, 8066)]:
        selected = {d for q in subset for d in q["relevant"] + q["irrelevant"]}
        if len(selected) != count:
            raise ValueError(f"MIRACL の段落数が一致しません: {scope}")
        documents = [d for key, d in docs.items() if key in selected]
        yield dict(dataset="miracl", scope=scope, documents=documents, queries=subset)


def prepare(out):
    raw = out / "raw"
    raw.mkdir(parents=True, exist_ok=True)
    for name in SOURCES:
        fetch(raw, name)
    for data in [*faq(raw), *miracl(raw)]:
        path = out / f"{data['dataset']}-{data['scope']}.json"
        path.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        print(path, len(data["queries"]), len(data["documents"]))


if __name__ == "__main__":
    prepare(Path(sys.argv[1]))
