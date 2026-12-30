import copy
import json
import tempfile
import unittest

from pathlib import Path

from benchmark_v2 import run_benchmark_v2
from cli import (
    measured,
    benchmark_outcome,
    benchmark_issue_matches,
)


class ConflictIntegrationTests(unittest.TestCase):

    def setUp(self):
        self.result = {
            "score": None,
            "providerCalls": 0,
            "comparables": [],
            "subjectGla": {
                "value": None,
                "status": "contradictory",
                "evidence": [
                    {
                        "value": "2475",
                        "status": "extracted",
                        "page": 1,
                    },
                    {
                        "value": "1976",
                        "status": "extracted",
                        "page": 2,
                    },
                ],
            },
            "appraisedValue": {
                "value": None,
                "status": "missing",
                "evidence": [],
            },
            "issues": [{
                "code": "contradictory_values",
                "field": "subjectGla",
            }],
        }

    def run_case(self, result):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)

            (folder / "synthetic.pdf").write_bytes(
                b"%PDF-synthetic-conflict-test"
            )

            manifest = folder / "manifest.json"

            manifest.write_text(json.dumps({
                "version": 2,
                "reports": [{
                    "id": "synthetic-conflict",
                    "vendor": "Synthetic",
                    "pdf": "synthetic.pdf",
                    "split": "development",
                    "expected": {
                        "subjectGla": {
                            "value": None,
                            "state": "contradictory",
                            "sources": [
                                {"value": "2475", "page": 1},
                                {"value": "1976", "page": 2},
                            ],
                        }
                    },
                }],
            }))

            output = run_benchmark_v2(
                manifest,
                lambda path: result,
                measured,
                benchmark_outcome,
                benchmark_issue_matches,
            )

            return output["vendors"]["Synthetic"]["development"]

    def test_correct_conflict_passes(self):
        group = self.run_case(self.result)

        self.assertEqual(group["accuracy"]["values"], 100)
        self.assertEqual(group["conflicts"]["exact"], 1)
        self.assertEqual(group["conflictSources"]["verified"], 2)
        self.assertEqual(group["unflaggedCriticalErrors"], 0)

    def test_wrong_source_fails(self):
        result = copy.deepcopy(self.result)
        result["subjectGla"]["evidence"][0]["value"] = "9999"

        group = self.run_case(result)

        self.assertEqual(group["accuracy"]["values"], 0)
        self.assertEqual(group["unflaggedCriticalErrors"], 1)

    def test_missing_issue_fails(self):
        result = copy.deepcopy(self.result)
        result["issues"] = []

        group = self.run_case(result)

        self.assertEqual(group["conflicts"]["different"], 1)
        self.assertEqual(group["unflaggedCriticalErrors"], 1)

    def test_wrong_source_page_fails(self):
        result = copy.deepcopy(self.result)
        result["subjectGla"]["evidence"][0]["page"] = 3

        group = self.run_case(result)

        self.assertEqual(group["accuracy"]["combined"], 0)

    def test_scored_result_rejected(self):
        result = copy.deepcopy(self.result)
        result["score"] = 85

        with self.assertRaises(ValueError):
            self.run_case(result)


if __name__ == "__main__":
    unittest.main()
