import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import prepare


class PreparationTest(unittest.TestCase):
    def test_download_is_verified_before_caching(self):
        with TemporaryDirectory() as tmp:
            raw = Path(tmp)
            (raw / "upstream").write_bytes(b"corrupt")
            source = ((raw / "upstream").as_uri(), "0" * 64)
            with patch.dict(prepare.SOURCES, {"source": source}):
                with self.assertRaisesRegex(ValueError, "SHA-256"):
                    prepare.fetch(raw, "source")
            self.assertEqual(list(raw.iterdir()), [raw / "upstream"])

    def test_changed_cache_is_rejected_before_parsing(self):
        with TemporaryDirectory() as tmp:
            Path(tmp, "corpus.parquet").write_bytes(b"broken")
            with self.assertRaisesRegex(ValueError, "SHA-256"):
                prepare.fetch(Path(tmp), "corpus.parquet")

    def test_missing_or_duplicate_ids(self):
        for rows in [[("", 1)], [(None, 1)], [("a", 1), ("a", 2)]]:
            with self.assertRaises(ValueError):
                prepare.unique(rows)

    def test_contradictory_judgements(self):
        with self.assertRaises(ValueError):
            prepare.judgements([("q", "d", "1"), ("q", "d", "0")])

    def test_merge_normalized_faq_questions_without_changing_originals(self):
        questions = {"1": " か\u3099 ", "2": "が", "3": "🦆" * 101, "4": "1 2 3 4 5 6 7 8 9"}
        merged, originals, excluded = prepare.filter_faq(questions, dict.fromkeys(questions, "a") | {"2": "b"})
        self.assertEqual(len(merged), 1)
        self.assertEqual(merged[0]["text"], "が")
        self.assertEqual(merged[0]["relevant"], ["a", "b"])
        self.assertEqual([row["relevant"] for row in originals], [["a"], ["b"]])
        self.assertEqual(excluded, [{"id": "3", "reason": "length"}, {"id": "4", "reason": "terms"}])
