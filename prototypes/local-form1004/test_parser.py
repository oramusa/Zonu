import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from reportlab.pdfgen.canvas import Canvas
from reportlab.lib.utils import ImageReader
from PIL import Image

from cli import benchmark, measured
from parser import parse


def fixture(path, *, conflict=False, bad_total=False, scan=False, continuation=True, duplicate=False, legacy_value=False, positive=False, bad_net=False):
    c = Canvas(str(path), pagesize=(612, 792), invariant=1)
    if scan:
        c.drawImage(ImageReader(Image.new("RGB", (75, 75), "gray")), 30, 300)
    else:
        for i, numbers in enumerate([(1, 2), (2 if duplicate else 4,)] if continuation else [(1, 2)]):
            c.setFont("Helvetica", 9)
            c.drawString(30, 740, "Synthetic Form 1004 / " + ("Additional Comparable Sales" if i else "Sales Comparison"))
            x = [30, 220, 305]
            for _ in numbers:
                x.append(x[-1]+130)
            rows = [
                ("Feature", "Subject", [f"Comparable Sale #{n}" for n in numbers], False),
                ("Sale Price", "", ["$300,000"] * len(numbers), False),
                ("Value Adjustments", "Description", [("Description", "$ Adjustment")] * len(numbers), True),
                ("Gross Living Area", "1,850", [("1,700 sq. ft.", "+$5,000" if positive else "($4,000)" if bad_net else "($5,000)")] * len(numbers), True),
                ("Site", "4,000", [("4,500", "0" if n == 1 else "") for n in numbers], True),
                ("Net Adjustment (Total)", "", [("", "$+5,000" if positive else "-$5,000")] * len(numbers), True),
                ("Adjusted Sale Price of Comparables", "", ["$294,000" if bad_total else "$305,000" if positive else "$295,000"] * len(numbers), False),
            ]
            for j, (label, sub, values, split) in enumerate(rows):
                top = 700 - j*25
                c.line(x[0], top, x[-1], top)
                for edge in x:
                    c.line(edge, top, edge, top-25)
                c.drawString(x[0]+3, top-16, label)
                c.drawString(x[1]+3, top-16, sub)
                for k, value in enumerate(values):
                    left = x[k+2]
                    if split:
                        c.line(left+70, top, left+70, top-25)
                        c.drawString(left+3, top-16, value[0])
                        c.drawString(left+72, top-16, value[1])
                    else:
                        c.drawString(left+3, top-16, value)
            c.line(x[0], 700-len(rows)*25, x[-1], 700-len(rows)*25)
            if i == 0:
                c.drawString(30, 460, f"Above Grade Finished Area: {'1,580' if conflict else '1,850'}")
                c.drawString(30, 438, "Indicated Value by Sales Comparison Approach: $299,000")
                if legacy_value:
                    c.drawString(30, 416, "the real property that is the subject of this report is")
                    c.drawString(30, 403, "$305,000, as of 12/10/2026, effective date.")
                else:
                    c.drawString(30, 416, "Final Opinion of Market Value: $305,000")
            if i == 0 and continuation:
                c.showPage()
    c.save()


class ParserTests(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.pdf = Path(self.dir.name) / "synthetic.pdf"

    def test_geometry_and_continuation_preserve_order_sign_blank_and_provenance(self):
        fixture(self.pdf)
        result = parse(self.pdf)
        self.assertEqual(result["status"], "extracted_for_review")
        self.assertIsNone(result["score"])
        self.assertEqual(result["subjectGla"]["value"], "1850")
        self.assertEqual(result["appraisedValue"]["value"], "305000")
        comps = result["comparables"]
        self.assertEqual([c["number"] for c in comps], [1, 2, 4])
        self.assertEqual(comps[2]["numberEvidence"]["page"], 2)
        self.assertEqual(comps[0]["fields"]["salePrice"]["value"], "300000")
        self.assertEqual(comps[0]["fields"]["grossLivingArea"]["value"], "1700")
        self.assertEqual(comps[0]["adjustments"][0]["raw"], "($5,000)")
        self.assertEqual(comps[0]["adjustments"][0]["value"], "-5000")
        self.assertEqual(comps[0]["adjustments"][1]["value"], "0")
        self.assertIsNone(comps[1]["adjustments"][1]["value"])
        self.assertEqual(comps[1]["adjustments"][1]["status"], "missing")
        self.assertEqual(comps[0]["adjustments"][0]["bbox"], [375, 167, 435, 192])

    def test_positive_signs_on_main_and_continuation_grids(self):
        fixture(self.pdf, positive=True)
        with patch("socket.socket", side_effect=AssertionError("Network forbidden")):
            result = parse(self.pdf)
        self.assertIsNone(result["score"])
        self.assertEqual(result["issues"], [])
        self.assertEqual([c["number"] for c in result["comparables"]], [1, 2, 4])
        for comp, page, left in zip(result["comparables"], (1, 1, 2), (375, 505, 375)):
            cell = comp["adjustments"][0]
            self.assertEqual((cell["raw"], cell["value"]), ("+$5,000", "5000"))
            self.assertEqual(cell["page"], page)
            self.assertEqual(cell["bbox"], [left, 167, left + 60, 192])
            self.assertEqual(comp["fields"]["netAdjustment"]["value"], "5000")
            self.assertEqual(comp["fields"]["adjustedValue"]["value"], "305000")

    def test_conflicting_gla_and_adjusted_sale_arithmetic(self):
        fixture(self.pdf, conflict=True, bad_total=True)
        result = parse(self.pdf)
        self.assertEqual(result["status"], "review_required")
        self.assertIsNone(result["subjectGla"]["value"])
        self.assertEqual({e["value"] for e in result["subjectGla"]["evidence"]}, {"1850", "1580"})
        self.assertIn("adjusted_price_discrepancy", {i["code"] for i in result["issues"]})

    def test_net_discrepancy_with_blank_cells(self):
        fixture(self.pdf, bad_net=True)
        result = parse(self.pdf)
        self.assertEqual(result["status"], "review_required")
        self.assertIsNone(result["score"])
        self.assertEqual({i["comparable"] for i in result["issues"] if i["code"] == "net_adjustment_discrepancy"}, {1, 2, 4})
        self.assertIsNone(result["comparables"][1]["adjustments"][1]["value"])

    def test_benchmark_rejects_scored_result(self):
        fixture(self.pdf)
        manifest = Path(self.dir.name) / "manifest.json"
        manifest.write_text(json.dumps([{"pdf": self.pdf.name, "vendor": "synthetic", "expected": {}}]))
        for unsafe in ({"score": 1, "providerCalls": 0}, {"score": None, "providerCalls": 1}):
            with patch("cli.parse", return_value=unsafe), self.assertRaises(ValueError):
                benchmark(manifest)

    def test_duplicate_comparable_is_review_required(self):
        fixture(self.pdf, duplicate=True)
        result = parse(self.pdf)
        self.assertIn("duplicate_comparable_number", {i["code"] for i in result["issues"]})
        _, states = measured(result)
        self.assertEqual(states["comparableOrder"], "contradictory")
        self.assertEqual(states["comp.2.salePrice"], "contradictory")

    def test_legacy_reconciliation_does_not_borrow_indicated_value(self):
        fixture(self.pdf, legacy_value=True)
        self.assertEqual(parse(self.pdf)["appraisedValue"]["value"], "305000")

    def test_image_only_needs_ocr(self):
        fixture(self.pdf, scan=True)
        result = parse(self.pdf)
        self.assertEqual(result["status"], "ocr_needed")
        self.assertIsNone(result["score"])

    def test_benchmark_uses_no_connections_and_no_report_values_in_output(self):
        fixture(self.pdf)
        manifest = Path(self.dir.name) / "manifest.json"
        manifest.write_text(json.dumps([{"pdf": self.pdf.name, "vendor": "synthetic",
            "expected": {"subjectGla": "1850", "appraisedValue": "305000",
                         "comparableOrder": [1, 2, 4], "comp.1.adjustment.2": "0",
                         "comp.2.adjustment.2": None, "comp.4.salePrice": "300000"}}]))
        with patch("socket.socket", side_effect=AssertionError("Network forbidden")):
            report = benchmark(manifest)
        self.assertEqual(report["providerCalls"], 0)
        self.assertEqual(report["vendors"]["synthetic"]["fields"]["salePrice"]["exact"], 1)
        self.assertNotIn("305000", json.dumps(report))

    def test_benchmark_counts_silent_missing_fields(self):
        fixture(self.pdf)
        manifest = Path(self.dir.name) / "manifest.json"
        manifest.write_text(json.dumps([{"pdf": self.pdf.name, "vendor": "synthetic",
            "expected": {"comp.99.salePrice": "300000"}}]))
        report = benchmark(manifest)["vendors"]["synthetic"]
        self.assertEqual(report["fields"]["salePrice"]["miss"], 1)
        self.assertEqual(report["unflaggedDifferences"]["salePrice"], 1)

    def test_cli_returns_no_score(self):
        fixture(self.pdf)
        raw = subprocess.check_output([sys.executable, str(Path(__file__).with_name("cli.py")), str(self.pdf)])
        self.assertIsNone(json.loads(raw)["score"])


if __name__ == "__main__":
    unittest.main()
