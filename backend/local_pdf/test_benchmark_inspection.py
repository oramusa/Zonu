"""Independent source expectations for inspection benchmark inputs."""
import copy
import hashlib
import json
import tempfile
import unittest
from pathlib import Path

import pdfplumber

from benchmark_v2 import run_benchmark_v2, validate_manifest
from cli import measured, benchmark_outcome, benchmark_issue_matches
from parser import parse
from test_certification_layout import fixture

PREFIX = "certification.inspection."
SUBJECT_TYPE = PREFIX + "subjectInspectionType"
SUBJECT_DATE = PREFIX + "subjectInspectionDate"
COMP_TYPE = PREFIX + "comparablesInspectionType"
COMP_DATE = PREFIX + "comparablesInspectionDate"


def manifest(expected, pdf="sample.pdf"):
    return {"version": 2, "reports": [{
        "id": "synthetic-cert", "vendor": "SYNTHETIC",
        "pdf": pdf, "split": "development", "expected": expected,
    }]}


class InspectionBenchmarkTests(unittest.TestCase):
    def run_case(self, source, expected, transform=lambda x:x):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            (folder / "sample.pdf").write_bytes(source.getvalue())
            index = folder / "manifest.json"
            index.write_text(json.dumps(manifest(expected)))
            result = run_benchmark_v2(
                index, lambda p: transform(parse(p)), measured,
                benchmark_outcome, benchmark_issue_matches,
            )
            self.assertEqual(result["providerCalls"], 0)
            self.assertNotIn("2026-12-01", json.dumps(result))
            return result["vendors"]["SYNTHETIC"]["development"]

    def selected_expectations(self, source):
        # Read the ground truth from source labels, not from parser output.
        with pdfplumber.open(source) as pdf:
            page = pdf.pages[1]
            def bounds(text):
                hit = page.search(text, regex=False)[0]
                return [hit[k] for k in ("x0","top","x1","bottom")]
            def selection(bbox):
                return {"page": 2, "bbox": bbox, "raw": "X"}
            def spec(value, bbox, checkbox):
                return {"state": "extracted", "value": value, "page": 2,
                        "bbox": bbox, "selection": selection(checkbox)}
            def union(label, checkbox):
                b = bounds(label)
                return [min(b[0],checkbox[0]), min(b[1],checkbox[1]),
                        max(b[2],checkbox[2]), max(b[3],checkbox[3])]
            # The rectangles are independently fixed by the fixture generator.
            subject_box = [316,225,324,233]
            comp_box = [316,335,324,343]
            return {
                SUBJECT_TYPE: spec("Exterior from street", union(
                    "Did inspect exterior of subject property from street", subject_box), subject_box),
                SUBJECT_DATE: spec("2026-12-01", bounds("12/01/2026"), subject_box),
                COMP_TYPE: spec("Exterior from street", union(
                    "Did inspect exterior of comparable sales from street", comp_box), comp_box),
                COMP_DATE: spec("2026-12-02", bounds("12/02/2026"), comp_box),
            }

    def test_actual_pdf_four_field_benchmark(self):
        source = fixture()
        group = self.run_case(source, self.selected_expectations(source))
        self.assertEqual(group["combined"]["exact"], 4)
        self.assertEqual(group["inspectionSelections"]["exact"], 4)
        self.assertEqual(group["unflaggedCriticalErrors"], 0)

    def test_correct_value_wrong_selected_checkbox_fails_combined(self):
        source = fixture()
        expected = self.selected_expectations(source)
        expected[SUBJECT_TYPE]["selection"]["bbox"] = [316,255,324,263]
        group = self.run_case(source, expected)
        self.assertEqual(group["values"]["exact"], 4)
        self.assertEqual(group["combined"]["exact"], 3)
        self.assertEqual(group["inspectionSelections"]["different"], 1)
        self.assertEqual(group["unflaggedCriticalErrors"], 1)

    def test_wrong_checkbox_mark_fails_selection(self):
        source = fixture()
        expected = self.selected_expectations(source)
        expected[SUBJECT_DATE]["selection"]["raw"] = "graphical_x"
        group = self.run_case(source, expected)
        self.assertEqual(group["provenanceErrors"]["selection"], 1)
        self.assertEqual(group["unflaggedCriticalErrors"], 1)

    def test_duplicate_inspection_sources_cannot_pass(self):
        source = fixture()
        def transform(result):
            result["certificationEvidence"].append(copy.deepcopy(result["certificationEvidence"][0]))
            return result
        group = self.run_case(source, self.selected_expectations(source), transform)
        self.assertEqual(group["combined"]["different"], 4)
        self.assertEqual(group["unflaggedCriticalErrors"], 4)

    def test_multiple_checkboxes_abstention_does_not_inflate_accuracy(self):
        source = fixture(subject_marks=("","X","X"))
        group = self.run_case(source, {
            SUBJECT_TYPE: {"state":"not_extracted", "value":None},
            SUBJECT_DATE: {"state":"not_extracted", "value":None},
        })
        self.assertEqual(group["negativeControls"]["exact"], 2)
        self.assertIsNone(group["accuracy"]["values"])
        self.assertEqual(group["unflaggedCriticalErrors"], 0)

    def test_incorrect_negative_control_or_duplicate_populated_source_fails(self):
        source = fixture()
        def transform(result):
            result["certificationEvidence"].append(copy.deepcopy(result["certificationEvidence"][0]))
            return result
        group = self.run_case(source, {
            SUBJECT_TYPE: {"state":"not_extracted", "value":None},
        }, transform)
        self.assertEqual(group["negativeControls"]["different"], 1)
        self.assertEqual(group["unflaggedCriticalErrors"], 1)

    def test_pinned_pdf_hash_blocks_annotation_mismatch_before_parse(self):
        source = fixture()
        expected = self.selected_expectations(source)
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            pdf = folder / "sample.pdf"
            pdf.write_bytes(source.getvalue())
            index = folder / "manifest.json"
            entry = manifest(expected)
            entry["reports"][0]["expectedSha256"] = hashlib.sha256(pdf.read_bytes()).hexdigest()
            index.write_text(json.dumps(entry))
            report = run_benchmark_v2(index, parse, measured, benchmark_outcome, benchmark_issue_matches)
            self.assertEqual(report["vendors"]["SYNTHETIC"]["development"]["pinnedReports"],1)
            pdf.write_bytes(pdf.read_bytes()+b"changed")
            def should_not_parse(path):
                self.fail("Hash-mismatched PDF must not be parsed")
            with self.assertRaisesRegex(ValueError,"fingerprint"):
                run_benchmark_v2(index,should_not_parse,measured,benchmark_outcome,benchmark_issue_matches)
            entry["reports"][0]["expectedSha256"] = "not-a-hash"
            with self.assertRaisesRegex(ValueError,"SHA-256"):
                validate_manifest(entry)

    def test_reject_invalid_manifest_fields_and_checkbox_provenance(self):
        source = fixture()
        expected = self.selected_expectations(source)
        for change in (
            lambda e: e[SUBJECT_TYPE].pop("selection"),
            lambda e: e[SUBJECT_TYPE]["selection"].update(page=3),
            lambda e: e[SUBJECT_DATE].pop("bbox"),
            lambda e: e[SUBJECT_TYPE]["selection"].update(bbox=[-1,2,3,4]),
            lambda e: e.update({"firstPage.garageCapacity":{"state":"not_extracted","value":None}}),
        ):
            entry = copy.deepcopy(expected)
            change(entry)
            with self.assertRaises(ValueError):
                validate_manifest(manifest(entry))


if __name__ == "__main__":
    unittest.main()
