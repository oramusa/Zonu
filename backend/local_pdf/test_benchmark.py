"""Regression tests for offline benchmark evidence."""

import unittest

from cli import (
    benchmark_evidence_state,
    benchmark_outcome,
    measured,
)


class BenchmarkTests(unittest.TestCase):

    def test_evidence_classification(self):
        base = dict(
            value=None,
            raw="",
            status="missing",
            page=1,
            bbox=[10, 20, 30, 40],
        )

        cases = (
            ({}, "verified_blank"),
            ({"raw": " "}, "verified_blank"),
            ({"bbox": None}, "missing"),
            ({"page": None}, "missing"),
            ({"page": 0}, "missing"),
            ({"bbox": [30, 40, 10, 20]}, "missing"),
            ({"bbox": []}, "missing"),
            ({"bbox": [0, 0, float("inf"), 20]}, "missing"),
            ({"raw": "?"}, "missing"),
            ({"raw": None}, "missing"),
            ({"status": "ambiguous"}, "ambiguous"),
            ({"status": "contradictory"}, "contradictory"),
            ({"status": "extracted", "value": "0",
              "raw": "0"}, "extracted"),
            ({"status": "extracted", "value": "-5000",
              "raw": "-$5,000"}, "extracted"),
            ({"status": "extracted", "value": "5000",
              "raw": "+$5,000"}, "extracted"),
            ({"status": "extracted", "value": False},
             "extracted"),
            ({"status": "extracted"}, "missing"),
        )

        for overrides, expected in cases:
            with self.subTest(overrides=overrides):
                cell = dict(base)
                cell.update(overrides)
                self.assertEqual(
                    benchmark_evidence_state(cell),
                    expected,
                )

    def test_comparison_outcomes(self):
        cases = (
            (True, None, "verified_blank", None, "exact"),
            (True, None, "missing", None, "miss"),
            (False, None, None, None, "miss"),
            (True, None, "verified_blank", "0", "miss"),
            (True, "0", "extracted", None, "different"),
            (True, "0", "extracted", "0", "exact"),
            (True, "-5000", "extracted", "-5000", "exact"),
            (True, "5000", "extracted", "-5000", "different"),
            (True, False, "extracted", False, "exact"),
            (True, False, "extracted", 0, "different"),
            (True, None, "ambiguous", None, "ambiguous"),
            (True, "5000", "contradictory",
             "5000", "contradictory"),
            (True, "5000", "missing", "5000", "miss"),
            (True, [1, 2, 4], None, [1, 2, 4], "exact"),
            (True, [1, 4, 2], None, [1, 2, 4], "different"),
        )

        for present, actual, state, expected, target in cases:
            with self.subTest(
                actual=actual, state=state, expected=expected
            ):
                self.assertEqual(
                    benchmark_outcome(
                        present, actual, state, expected
                    ),
                    target,
                )

    def test_extended_field_coverage(self):
        cell = dict(
            value="1850",
            raw="1850",
            status="extracted",
            page=1,
            bbox=[10, 20, 30, 40],
        )

        result = dict(
            subjectGla=cell,
            appraisedValue=cell,
            comparables=[],
            firstPageEvidence=[
                {"grossLivingArea": cell}
            ],
            indicatedSalesComparisonValue=cell,
        )

        fields, states = measured(result)

        self.assertEqual(
            fields["firstPage.grossLivingArea"], "1850"
        )
        self.assertEqual(
            states["firstPage.grossLivingArea"], "extracted"
        )
        self.assertEqual(
            fields["indicatedSalesComparisonValue"], "1850"
        )

    def test_repeated_first_page_evidence(self):
        cell = dict(
            value="1850",
            status="extracted",
        )

        result = dict(
            subjectGla=cell,
            appraisedValue=cell,
            comparables=[],
            firstPageEvidence=[
                {"grossLivingArea": cell},
                {"grossLivingArea": cell},
            ],
        )

        fields, states = measured(result)

        self.assertIsNone(
            fields["firstPage.grossLivingArea"]
        )
        self.assertEqual(
            states["firstPage.grossLivingArea"],
            "contradictory",
        )



    def test_field_level_issue_attribution(self):
        from cli import benchmark_issue_matches

        cases = (
            ("subjectGla",
             {"code": "contradictory_values",
              "field": "subjectGla"}, True),

            ("appraisedValue",
             {"code": "missing_value",
              "field": "appraisedValue"}, True),

            ("subjectGla",
             {"code": "missing_value",
              "field": "appraisedValue"}, False),

            ("comp.1.netAdjustment",
             {"code": "contradictory_value",
              "field": "netAdjustment",
              "comparable": 1}, True),

            ("comp.2.netAdjustment",
             {"code": "contradictory_value",
              "field": "netAdjustment",
              "comparable": 1}, False),

            ("comp.1.salePrice",
             {"code": "contradictory_value",
              "field": "netAdjustment",
              "comparable": 1}, False),

            ("comp.1.adjustment.3",
             {"code": "net_adjustment_discrepancy",
              "comparable": 1}, False),

            ("subjectGla",
             {"code": "partial_coordinate_grid",
              "page": 2}, False),

            ("firstPage.propertyAddress",
             {"code": "cross_page_discrepancy",
              "field": "propertyAddress"}, False),

            ("comp.1.pricePerSqFt",
             {"code": "price_per_sqft_discrepancy",
              "comparable": 1}, False),

            ("comp.1.netAdjustment",
             {"code": "missing_value",
              "field": "netAdjustment"}, False),

            ("comp.1.netAdjustment",
             {"code": "missing_value",
              "field": "netAdjustment",
              "comparable": True}, False),
        )

        for key, issue, expected in cases:
            with self.subTest(key=key, issue=issue):
                self.assertEqual(
                    benchmark_issue_matches(key, issue),
                    expected,
                )

    def test_unrelated_issue_cannot_hide_difference(self):
        import json
        import tempfile
        from pathlib import Path
        from unittest.mock import patch
        from cli import benchmark

        result = dict(
            subjectGla=dict(
                value="2100",
                status="extracted",
            ),
            appraisedValue=dict(
                value=None,
                status="missing",
            ),
            comparables=[],
            issues=[
                dict(
                    code="missing_value",
                    field="appraisedValue",
                ),
                dict(
                    code="partial_coordinate_grid",
                    page=2,
                ),
            ],
            status="review_required",
            score=None,
            providerCalls=0,
        )

        with tempfile.TemporaryDirectory() as tmp:
            manifest = Path(tmp) / "manifest.json"

            manifest.write_text(json.dumps([
                dict(
                    pdf="synthetic.pdf",
                    vendor="SYNTHETIC",
                    expected=dict(
                        subjectGla="2500",
                        appraisedValue="450000",
                    ),
                )
            ]))

            with patch("cli.parse", return_value=result):
                report = benchmark(manifest)

        vendor = report["vendors"]["SYNTHETIC"]

        self.assertEqual(
            vendor["totalDifferences"]["subjectGla"], 1
        )
        self.assertEqual(
            vendor["totalDifferences"]["appraisedValue"], 1
        )
        self.assertEqual(
            vendor["unflaggedDifferences"]["subjectGla"], 1
        )
        self.assertEqual(
            vendor["flaggedDifferences"]["appraisedValue"], 1
        )
        self.assertEqual(
            vendor["flaggedDifferences"]["subjectGla"], 0
        )
        self.assertEqual(
            sum(vendor["totalDifferences"].values()), 2
        )
        self.assertEqual(report["providerCalls"], 0)
        self.assertEqual(report["hostedAiCostUsd"], 0)

        serialized = json.dumps(report)

        for value in ("2100", "2500", "450000"):
            self.assertNotIn(value, serialized)


if __name__ == "__main__":
    unittest.main()
