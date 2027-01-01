"""Conservative sample acceptance checks for independently reviewed reports.

A passing result is not a production release decision or a verification of
the user's annotation attestations.
"""
from collections import Counter

from benchmark_v2 import INSPECTION_FIELDS


def independent_gate(reports, result):
    """Evaluate each vendor/split separately without exposing source values."""
    blockers = []
    if result.get("version") != 2 or result.get("providerCalls") != 0:
        return {"status": "blocked", "blockers": ["invalid_offline_result"],
                "productionReadinessVerified": False}

    vendors = result["vendors"]
    for vendor in ("ACI", "TOTAL"):
        rows = [row for row in reports if row["vendor"] == vendor]
        splits = Counter(row["split"] for row in rows)

        def block(code, split=None):
            item = {"vendor": vendor, "code": code}
            if split is not None:
                item["split"] = split
            if item not in blockers:
                blockers.append(item)

        if splits["development"] < 2 or splits["holdout"] < 1:
            block("need_two_development_and_one_holdout")

        for row in rows:
            if row.get("independentGroundTruth") is not True:
                block("manual_independent_annotation_attestation_missing", row["split"])
            if "expectedSha256" not in row:
                block("input_fingerprint_missing", row["split"])
            expectations = row["expected"]
            if not {"subjectGla", "appraisedValue", "comparableOrder"} <= expectations.keys():
                block("core_field_annotations_missing", row["split"])
            for key, spec in expectations.items():
                if spec["state"] == "contradictory":
                    if any("bbox" not in source for source in spec["sources"]):
                        block("conflict_source_bounds_missing", row["split"])
                elif (key != "comparableOrder" and spec["state"] != "not_extracted"
                      and not all(k in spec for k in ("page", "bbox"))):
                    block("source_location_annotations_missing", row["split"])

        for split in ("development", "holdout"):
            group = vendors.get(vendor, {}).get(split)
            if not group:
                block("split_not_measured", split)
                continue
            if group["reports"] != splits[split] or group["pinnedReports"] != group["reports"]:
                block("incomplete_or_unpinned_split", split)

            for category, threshold in (("values", 99), ("critical", 100),
                                        ("page", 100), ("bbox", 100), ("combined", 99)):
                counts = group[category]
                total = sum(counts.values())
                # Compare integer counts, not rounded display percentages.
                if total == 0 or counts["exact"] * 100 < threshold * total:
                    block(category + "_target_not_met", split)

            # Values and independently annotated source provenance must both
            # be present, even if the aggregate value accuracy is high.
            coverage = group["provenanceCoverage"]
            if (coverage["eligible"] == 0
                    or coverage["page"] != coverage["eligible"]
                    or coverage["bbox"] != coverage["eligible"]):
                block("full_source_location_coverage_missing", split)
            if group["unflaggedCriticalErrors"] or group["negativeControls"]["different"]:
                block("unsafe_critical_or_negative_control_result", split)
            if group["inspectionSelections"]["different"] or group["conflicts"]["different"]:
                block("inspection_or_conflict_evidence_mismatch", split)
            # Individually require all critical value/source matches, even if
            # the overall 99% combined threshold would hide a small failure.
            if group["provenanceErrors"]:
                if any(group["provenanceErrors"].values()):
                    block("source_evidence_mismatch", split)

        all_specs = [(key, spec) for row in rows for key, spec in row["expected"].items()]
        # Check that challenging layouts/values are actually represented.
        adjusted = [(key, spec) for key, spec in all_specs if ".adjustment." in key]
        def signed_adjustment(spec):
            from decimal import Decimal, InvalidOperation
            if spec["state"] != "extracted":
                return None
            try:
                value = Decimal(str(spec["value"]).replace(",", "").replace("$", ""))
                return value if value.is_finite() else None
            except InvalidOperation:
                return None
        amounts = [signed_adjustment(spec) for _, spec in adjusted]
        if not (any(v is not None and v > 0 for v in amounts)
                and any(v is not None and v < 0 for v in amounts)
                and any(v == 0 for v in amounts)
                and any(spec["state"] == "verified_blank" for _, spec in adjusted)):
            block("positive_negative_zero_and_blank_adjustments_needed")
        if not any(key.startswith("comp.") and key.split(".")[1].isdigit()
                   and int(key.split(".")[1]) >= 4 and key.endswith(".adjustedValue")
                   for key, spec in all_specs if spec["state"] == "extracted"):
            block("continuation_comparable_annotation_needed")
        if not any(key in INSPECTION_FIELDS and key.endswith("Type")
                   and spec["state"] == "extracted" for key, spec in all_specs):
            block("inspection_selection_annotation_needed")
        if not any(key in INSPECTION_FIELDS and spec["state"] == "not_extracted"
                   for key, spec in all_specs):
            block("inspection_negative_control_needed")

    return {"status": "blocked" if blockers else "sample_targets_met",
            "blockers": blockers, "productionReadinessVerified": False,
            "independentAttestationVerified": False}
