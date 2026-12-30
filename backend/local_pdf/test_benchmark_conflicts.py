import copy
import unittest

from benchmark_v2 import (
    validate_conflict_spec,
    conflict_matches,
)
from cli import benchmark_issue_matches


class ConflictBenchmarkTests(unittest.TestCase):

    def setUp(self):
        self.key = "subjectGla"

        self.spec = {
            "value": None,
            "state": "contradictory",
            "sources": [
                {"value": "2475", "page": 1},
                {"value": "1976", "page": 2},
            ],
        }

        self.cell = {
            "value": None,
            "status": "contradictory",
            "evidence": [
                {**item, "status": "extracted"}
                for item in self.spec["sources"]
            ],
        }

        self.issues = [{
            "code": "contradictory_values",
            "field": self.key,
        }]

    def matches(self):
        return conflict_matches(
            self.key,
            self.spec,
            self.cell,
            self.issues,
            benchmark_issue_matches,
        )

    def test_valid_conflict(self):
        validate_conflict_spec(self.key, self.spec)
        self.assertTrue(self.matches())

    def test_source_order_independent(self):
        self.cell["evidence"].reverse()
        self.assertTrue(self.matches())

    def test_wrong_source_value(self):
        self.cell["evidence"][0]["value"] = "9999"
        self.assertFalse(self.matches())

    def test_wrong_source_page(self):
        self.cell["evidence"][0]["page"] = 3
        self.assertFalse(self.matches())

    def test_missing_source(self):
        self.cell["evidence"].pop()
        self.assertFalse(self.matches())

    def test_unexpected_extra_source(self):
        self.cell["evidence"].append(
            copy.deepcopy(self.cell["evidence"][0])
        )
        self.assertFalse(self.matches())

    def test_missing_issue(self):
        self.issues.clear()
        self.assertFalse(self.matches())

    def test_unrelated_issue(self):
        self.issues[0]["field"] = "appraisedValue"
        self.assertFalse(self.matches())

    def test_wrong_issue_type(self):
        self.issues[0]["code"] = "missing_value"
        self.assertFalse(self.matches())

    def test_resolved_value_not_null(self):
        self.cell["value"] = "1976"
        self.assertFalse(self.matches())

    def test_wrong_status(self):
        self.cell["status"] = "extracted"
        self.assertFalse(self.matches())

    def test_duplicate_expected_values(self):
        self.spec["sources"][1]["value"] = "2475"

        with self.assertRaises(ValueError):
            validate_conflict_spec(self.key, self.spec)

    def test_bbox_validation(self):
        self.spec["sources"][0]["bbox"] = [10, 20, 30, 40]
        self.cell["evidence"][0]["bbox"] = [10, 20, 30, 40]

        self.assertTrue(self.matches())

        self.cell["evidence"][0]["bbox"] = [20, 20, 40, 40]

        self.assertFalse(self.matches())


if __name__ == "__main__":
    unittest.main()
