import unittest
from rerank import rank, measure, evaluate


class RerankTest(unittest.TestCase):
    def test_prefix_and_stable_ties(self):
        ids = list(range(25))
        scores = [0] * 9 + [1, 2] + [0] * 8 + [3]
        self.assertEqual(rank(ids, scores, 10), [9, 0, 1])
        self.assertEqual(rank(ids, scores, 20), [19, 10, 9])
        self.assertEqual(rank(ids[:2], [1, 2], 20), [1, 0])
        self.assertEqual(rank([], [], 20), [])

    def test_failure_keeps_original_order(self):
        def failed(*_):
            raise RuntimeError("private")

        for fn in [failed, lambda *_: [1], lambda *_: [0, float("nan")]]:
            scores, _ = measure(fn, "q", ["a", "b"])
            self.assertIsNone(scores)
            self.assertEqual(rank(["a", "b"], scores, 20), ["a", "b"])

    def test_only_existing_candidates_and_same_question(self):
        data = {"queries": [{"id": "1", "text": "q"}],
                "originalQueries": [{"id": "2", "text": "q"}],
                "documents": [{"id": x, "title": "t", "text": x} for x in "abc"]}
        run = {"rows": [{"id": "1", "top": ["a", "b"], "candidates": ["a", "b"]}],
               "originalRows": [{"id": "2", "top": ["a", "b"]}], "settings": {}}

        def score(query, docs):
            self.assertEqual(query, "q")
            self.assertEqual(docs, ["t\na", "t\nb"])
            return [1, 2]

        results, failures, _ = evaluate(data, run, score)
        self.assertEqual(failures, [])
        for result in results.values():
            for name in ["rows", "originalRows"]:
                self.assertEqual(result[name][0]["top"], ["b", "a"])
        run["rows"][0]["candidates"] = ["b", "a"]
        with self.assertRaises(ValueError):
            evaluate(data, run, score)

    def test_second_batch_failure_discards_first_batch(self):
        def score(_, docs):
            if len(docs) < 10:
                raise ValueError()
            return list(range(10))

        ids = list(range(11))
        scores, _ = measure(score, "q", ids)
        self.assertIsNone(scores)
        self.assertEqual(rank(ids, scores, 10), [0, 1, 2])

    def test_candidate_limit_and_invalid_ids(self):
        known = [str(i) for i in range(21)]
        data = {"queries": [{"id": "1", "text": "q"}],
                "documents": [{"id": x, "title": "", "text": x} for x in known]}

        def run(ids, score):
            row = {"id": "1", "top": ids[:3], "candidates": ids}
            return evaluate(data, {"rows": [row], "settings": {}}, score)

        results, _, _ = run(known[:20], lambda _, docs: [int(x) for x in docs])
        self.assertEqual(results[20]["rows"][0]["top"], ["19", "18", "17"])
        for ids in [["0", "0"], ["unknown"], known]:
            with self.assertRaises(ValueError):
                run(ids, lambda *_: self.fail("不正な候補を推論に渡した"))
