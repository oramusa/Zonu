"""Guard independent sample acceptance against misleading aggregate accuracy."""
import unittest
from collections import Counter

from benchmark_gate import independent_gate


def case():
    rows = []
    vendors = {}
    for vendor in ("ACI", "TOTAL"):
        vendors[vendor] = {}
        for split, count in (("development", 2), ("holdout", 1)):
            for i in range(count):
                specs = {
                    "subjectGla": "1800", "appraisedValue": "400000",
                    "comparableOrder": [1, 4], "comp.4.adjustedValue": "400000",
                    "comp.1.adjustment.1": "1000", "comp.1.adjustment.2": "-500",
                    "comp.1.adjustment.3": "0",
                    "certification.inspection.subjectInspectionType": "Exterior from street",
                }
                expected = {key: {"state": "extracted", "value": value,
                                  "page": 1, "bbox": [10, 10, 20, 20]}
                            for key, value in specs.items()}
                expected["comp.1.adjustment.4"] = {
                    "state": "verified_blank", "value": None,
                    "page": 1, "bbox": [10, 10, 20, 20]}
                expected["certification.inspection.subjectInspectionDate"] = {
                    "state": "not_extracted", "value": None}
                rows.append({"vendor": vendor, "split": split,
                             "independentGroundTruth": True, "expectedSha256": "a"*64,
                             "expected": expected})
            vendors[vendor][split] = {
                "reports": count, "pinnedReports": count,
                **{key: Counter(exact=10*count) for key in
                   ("values", "critical", "page", "bbox", "combined")},
                "provenanceCoverage": Counter(eligible=10*count, page=10*count, bbox=10*count),
                "unflaggedCriticalErrors": 0,
                "negativeControls": Counter(exact=count),
                "inspectionSelections": Counter(exact=count),
                "conflicts": Counter(), "provenanceErrors": Counter(),
            }
    return rows, {"version": 2, "providerCalls": 0, "vendors": vendors}


class IndependentGateTests(unittest.TestCase):
    def check_block(self, rows, result, code):
        gate = independent_gate(rows, result)
        self.assertEqual(gate["status"], "blocked")
        self.assertIn(code, {item["code"] for item in gate["blockers"]})
        self.assertFalse(gate["productionReadinessVerified"])

    def test_targets_met_does_not_claim_readiness_or_authenticity(self):
        gate = independent_gate(*case())
        self.assertEqual(gate["status"], "sample_targets_met")
        self.assertFalse(gate["productionReadinessVerified"])
        self.assertFalse(gate["independentAttestationVerified"])

    def test_missing_vendor_cannot_pass(self):
        rows, result = case()
        rows = [row for row in rows if row["vendor"] == "ACI"]
        del result["vendors"]["TOTAL"]
        self.check_block(rows, result, "split_not_measured")

    def test_missing_holdout_cannot_pass(self):
        rows, result = case()
        rows = [row for row in rows if row["split"] != "holdout"]
        del result["vendors"]["ACI"]["holdout"]
        self.check_block(rows, result, "need_two_development_and_one_holdout")

    def test_failures_in_one_split_not_hidden_by_other_split(self):
        rows, result = case()
        group = result["vendors"]["TOTAL"]["holdout"]
        group["critical"] = Counter(exact=99999, different=1)
        self.check_block(rows, result, "critical_target_not_met")

    def test_empty_denominator_and_inadequate_coverage(self):
        rows, result = case()
        group = result["vendors"]["ACI"]["holdout"]
        group["page"] = Counter()
        group["provenanceCoverage"]["page"] = 0
        self.check_block(rows, result, "page_target_not_met")
        self.check_block(rows, result, "full_source_location_coverage_missing")

    def test_attestation_and_hash_required(self):
        rows, result = case()
        del rows[0]["independentGroundTruth"]
        del rows[0]["expectedSha256"]
        self.check_block(rows, result, "manual_independent_annotation_attestation_missing")
        self.check_block(rows, result, "input_fingerprint_missing")

    def test_unannotated_source_bounds_cannot_pass(self):
        rows, result = case()
        del rows[0]["expected"]["appraisedValue"]["bbox"]
        self.check_block(rows, result, "source_location_annotations_missing")

    def test_negative_control_failure_and_source_mismatch(self):
        rows, result = case()
        group = result["vendors"]["TOTAL"]["development"]
        group["negativeControls"]["different"] = 1
        group["provenanceErrors"]["bbox"] = 1
        self.check_block(rows, result, "unsafe_critical_or_negative_control_result")
        self.check_block(rows, result, "source_evidence_mismatch")

    def test_no_continuation_or_blank_annotation_cannot_pass(self):
        rows, result = case()
        for row in rows:
            del row["expected"]["comp.4.adjustedValue"]
            del row["expected"]["comp.1.adjustment.4"]
        self.check_block(rows, result, "continuation_comparable_annotation_needed")
        self.check_block(rows, result, "positive_negative_zero_and_blank_adjustments_needed")
