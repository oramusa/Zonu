
"""Regression tests for benchmark V2."""

import json
import tempfile
import unittest

from pathlib import Path

from benchmark_v2 import (
    bbox_matches,
    collect_evidence,
    critical_field,
    valid_bbox,
    valid_page,
    validate_manifest,
    run_benchmark_v2,
    percentage,
    source_matches_for_spec,
)

from cli import (
    measured,
    benchmark_outcome,
    benchmark_issue_matches,
)


class BenchmarkV2Tests(unittest.TestCase):

    def test_page_validation(self):
        self.assertTrue(valid_page(1))

        for value in (None, 0, -1, True, "1", 1.0):
            self.assertFalse(valid_page(value))

    def test_bbox_validation(self):
        self.assertTrue(valid_bbox([10, 20, 30, 40]))

        for value in (
            None, [],
            [30, 20, 10, 40],
            [10, 40, 30, 20],
            [0, 0, float("inf"), 20],
            [-1, 0, 10, 20],
            [False, 0, 10, 20],
        ):
            self.assertFalse(valid_bbox(value))

    def test_bbox_tolerance(self):
        expected = [10, 20, 30, 40]

        self.assertTrue(
            bbox_matches([12, 20, 30, 40], expected)
        )

        self.assertFalse(
            bbox_matches([13, 20, 30, 40], expected)
        )

        self.assertFalse(bbox_matches(None, expected))

    def test_critical_fields(self):
        for key in (
            "subjectGla",
            "appraisedValue",
            "comparableOrder",
            "comp.1.salePrice",
            "comp.2.adjustment.23",
            "firstPage.grossLivingArea",
        ):
            self.assertTrue(critical_field(key))

        self.assertFalse(
            critical_field("firstPage.roofSurface")
        )

    def test_percentage(self):
        self.assertEqual(percentage(3, 4), 75.0)
        self.assertIsNone(percentage(0, 0))

    def test_duplicate_evidence(self):
        result = dict(
            comparables=[],
            firstPageEvidence=[
                {"grossLivingArea": {"value": "1850"}},
                {"grossLivingArea": {"value": "1850"}},
            ],
        )

        evidence = collect_evidence(result)

        self.assertIsNone(
            evidence["firstPage.grossLivingArea"]
        )

    def test_manifest_validation(self):
        with self.assertRaises(ValueError):
            validate_manifest(
                {"version": 2, "reports": []}
            )

        with self.assertRaises(ValueError):
            validate_manifest(
                {"version": 3, "reports": []}
            )

    def test_consensus_provenance_selects_only_matching_source_value(self):
        src1 = {"value": "1850", "status": "extracted", "page": 1, "bbox": [10,20,30,40]}
        src2 = {"value": "1850", "status": "extracted", "page": 2, "bbox": [50,60,70,80]}
        wrong = {"value": "1950", "status": "extracted", "page": 3, "bbox": [10,20,30,40]}
        cell = {"status": "extracted", "value": "1850", "evidence": [src1, src2, wrong]}
        spec = {"value": "1850", "page": 2, "bbox": [50,60,70,80]}
        self.assertEqual(source_matches_for_spec("subjectGla", cell, spec), [src1, src2])
        self.assertEqual(source_matches_for_spec("subjectGla", dict(cell, status="contradictory"), spec), [])

    def test_consensus_provenance_integrated_no_cross_source_borrowing(self):
        sources = [
            {"value":"1850","status":"extracted","page":1,"bbox":[10,20,30,40]},
            {"value":"1850","status":"extracted","page":2,"bbox":[50,60,70,80]},
        ]
        result = {"subjectGla":{"value":"1850","status":"extracted","evidence":sources},
                  "appraisedValue":{"value":"1850","status":"extracted","evidence":sources},
                  "comparables":[],"issues":[],"score":None,"providerCalls":0}
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp)
            (path/"sample.pdf").write_bytes(b"%PDF-synthetic-consensus")
            manifest = path/"manifest.json"
            manifest.write_text(json.dumps({"version":2,"reports":[{
                "id":"synthetic","vendor":"SYNTHETIC","pdf":"sample.pdf","split":"development",
                "expected":{
                    "subjectGla":{"state":"extracted","value":"1850","page":2,"bbox":[50,60,70,80]},
                    "appraisedValue":{"state":"extracted","value":"1850","page":1,"bbox":[50,60,70,80]},
                }
            }]}))
            group = run_benchmark_v2(manifest, lambda _:result, measured, benchmark_outcome,
                                     benchmark_issue_matches)["vendors"]["SYNTHETIC"]["development"]
        self.assertEqual(group["page"]["exact"], 2)
        self.assertEqual(group["bbox"]["exact"], 1)
        self.assertEqual(group["bbox"]["different"], 1)
        self.assertEqual(group["combined"]["exact"], 1)
        self.assertEqual(group["unflaggedCriticalErrors"], 1)

    def test_end_to_end_provenance(self):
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
            issues=[],
            score=None,
            providerCalls=0,
        )

        data = dict(
            version=2,
            reports=[
                dict(
                    id="synthetic-001",
                    vendor="SYNTHETIC",
                    pdf="synthetic.pdf",
                    split="holdout",
                    expected={
                        "subjectGla": dict(
                            value="1850",
                            state="extracted",
                            page=1,
                            bbox=[10, 20, 30, 40],
                        ),
                        "appraisedValue": dict(
                            value="1850",
                            state="extracted",
                            page=2,
                            bbox=[10, 20, 30, 40],
                        ),
                    },
                )
            ],
        )

        with tempfile.TemporaryDirectory() as tmp:
            manifest = Path(tmp) / "manifest.json"
            manifest.write_text(json.dumps(data))
            (Path(tmp) / "synthetic.pdf").write_bytes(
                b"%PDF-synthetic-fixture"
            )

            report = run_benchmark_v2(
                manifest,
                lambda path: result,
                measured,
                benchmark_outcome,
                benchmark_issue_matches,
            )

        group = report["vendors"]["SYNTHETIC"]["holdout"]

        self.assertEqual(
            group["accuracy"]["values"], 100.0
        )
        self.assertEqual(
            group["accuracy"]["page"], 50.0
        )
        self.assertEqual(
            group["accuracy"]["bbox"], 50.0
        )
        self.assertEqual(
            group["accuracy"]["combined"], 50.0
        )
        self.assertEqual(
            group["unflaggedCriticalErrors"], 1
        )
        self.assertEqual(report["providerCalls"], 0)
        self.assertNotIn("1850", json.dumps(report))



    def test_field_key_validation(self):
        from benchmark_v2 import valid_field_key

        for key in (
            "subjectGla",
            "firstPage.garageCapacity",
            "comp.1.salePrice",
            "comp.3.adjustment.23",
            "comp.2.description.condition",
        ):
            self.assertTrue(valid_field_key(key))

        for key in (
            "",
            "unknownRoot",
            "comp.0.salePrice",
            "comp.1.adjustment.0",
            "comp.1.adjustment.24",
            "comp.x.salePrice",
            "firstPage.",
        ):
            self.assertFalse(valid_field_key(key))

    def test_fingerprint(self):
        from benchmark_v2 import pdf_fingerprint

        with tempfile.TemporaryDirectory() as tmp:
            a = Path(tmp) / "a.pdf"
            b = Path(tmp) / "b.pdf"

            a.write_bytes(b"same PDF")
            b.write_bytes(b"same PDF")

            self.assertEqual(
                pdf_fingerprint(a),
                pdf_fingerprint(b),
            )

            b.write_bytes(b"different PDF")

            self.assertNotEqual(
                pdf_fingerprint(a),
                pdf_fingerprint(b),
            )

    def test_duplicate_pdf_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)

            for name in ("a.pdf", "b.pdf"):
                (root / name).write_bytes(b"same PDF")

            reports = [
                dict(
                    id=name,
                    vendor="SYNTHETIC",
                    pdf=name,
                    split=split,
                    expected={
                        "subjectGla": {
                            "value": "1850",
                            "state": "extracted",
                        }
                    },
                )
                for name, split in (
                    ("a.pdf", "development"),
                    ("b.pdf", "holdout"),
                )
            ]

            manifest = root / "manifest.json"

            manifest.write_text(json.dumps(
                dict(version=2, reports=reports)
            ))

            cell = dict(
                value="1850",
                status="extracted",
            )

            result = dict(
                subjectGla=cell,
                appraisedValue=cell,
                comparables=[],
                issues=[],
                score=None,
                providerCalls=0,
            )

            with self.assertRaisesRegex(
                ValueError, "Duplicate PDF content"
            ):
                run_benchmark_v2(
                    manifest,
                    lambda path: result,
                    measured,
                    benchmark_outcome,
                    benchmark_issue_matches,
                )

    def test_strict_manifest_version(self):
        for version in (2.0, "2", True, None):
            with self.assertRaises(ValueError):
                validate_manifest({
                    "version": version,
                    "reports": [],
                })


if __name__ == "__main__":
    unittest.main()
