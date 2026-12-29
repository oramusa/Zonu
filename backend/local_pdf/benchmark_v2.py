
"""Offline Form 1004 benchmark V2."""

import hashlib
import json
import re
import math
import time

from collections import Counter, defaultdict


def valid_page(value):
    return type(value) is int and value > 0


def valid_bbox(value):
    return (
        isinstance(value, (list, tuple))
        and len(value) == 4
        and all(
            type(v) in (int, float)
            and math.isfinite(v)
            for v in value
        )
        and value[0] >= 0
        and value[1] >= 0
        and value[0] < value[2]
        and value[1] < value[3]
    )


def bbox_matches(actual, expected, tolerance=2.0):
    if not valid_bbox(actual):
        return False

    if not valid_bbox(expected):
        return False

    return all(
        abs(a - b) <= tolerance
        for a, b in zip(actual, expected)
    )


def critical_field(key):
    if key in (
        "subjectGla",
        "appraisedValue",
        "comparableOrder",
        "indicatedSalesComparisonValue",
        "firstPage.propertyAddress",
        "firstPage.grossLivingArea",
    ):
        return True

    if key.startswith("comp."):
        parts = key.split(".", 2)

        if len(parts) != 3:
            return False

        field = parts[2]

        return (
            field in (
                "salePrice",
                "grossLivingArea",
                "netAdjustment",
                "adjustedValue",
                "grossAdjustmentPercent",
            )
            or field.startswith("adjustment.")
        )

    return False


def collect_evidence(result):
    evidence = {}

    def add(key, cell):
        if key in evidence:
            evidence[key] = None
        else:
            evidence[key] = (
                cell if isinstance(cell, dict)
                else None
            )

    for key in (
        "subjectGla",
        "appraisedValue",
        "indicatedSalesComparisonValue",
    ):
        add(key, result.get(key))

    for fields in result.get("firstPageEvidence", []):
        for key, cell in fields.items():
            add("firstPage." + key, cell)

    counts = Counter(
        c["number"] for c in result["comparables"]
    )

    for comp in result["comparables"]:
        prefix = f'comp.{comp["number"]}.'

        cells = dict(comp["fields"])

        for i, cell in enumerate(
            comp["adjustments"], 1
        ):
            cells[f"adjustment.{i}"] = cell

        for key, cell in comp.get(
            "descriptions", {}
        ).items():
            cells["description." + key] = cell

        cells["grossAdjustmentPercent"] = comp.get(
            "grossAdjustmentPercent"
        )

        for key, cell in cells.items():
            add(
                prefix + key,
                cell if counts[comp["number"]] == 1
                else None
            )

    return evidence



def pdf_fingerprint(path):
    """Detect identical PDF content without exposing it."""
    digest = hashlib.sha256()

    with path.open("rb") as stream:
        for chunk in iter(
            lambda: stream.read(1024 * 1024), b""
        ):
            digest.update(chunk)

    return digest.hexdigest()


def valid_field_key(key):
    if not isinstance(key, str):
        return False

    return bool(re.fullmatch(
        r"(subjectGla|appraisedValue|"
        r"comparableOrder|"
        r"indicatedSalesComparisonValue|"
        r"firstPage\.[A-Za-z][A-Za-z0-9]*|"
        r"comp\.[1-9][0-9]*\."
        r"([A-Za-z][A-Za-z0-9]*|"
        r"description\.[A-Za-z][A-Za-z0-9]*|"
        r"adjustment\.([1-9]|1[0-9]|2[0-3])))",
        key,
    ))


def validate_manifest(data):
    if not isinstance(data, dict):
        raise ValueError("Invalid V2 manifest")

    if (
        type(data.get("version")) is not int
        or data["version"] != 2
    ):
        raise ValueError("Unsupported manifest version")

    reports = data.get("reports")

    if not isinstance(reports, list) or not reports:
        raise ValueError("Empty benchmark")

    ids = set()
    paths = set()

    for row in reports:
        if not isinstance(row, dict):
            raise ValueError("Invalid report entry")

        for key in ("id", "vendor", "pdf"):
            if (
                not isinstance(row.get(key), str)
                or not row[key].strip()
            ):
                raise ValueError("Invalid report metadata")

        if row["id"] in ids or row["pdf"] in paths:
            raise ValueError("Duplicate benchmark report")

        ids.add(row["id"])
        paths.add(row["pdf"])

        if row.get("split") not in (
            "development", "holdout"
        ):
            raise ValueError("Invalid benchmark split")

        expected = row.get("expected")

        if not isinstance(expected, dict) or not expected:
            raise ValueError("Missing expected fields")

        for key, spec in expected.items():
            if not valid_field_key(key):
                raise ValueError("Invalid field key")
            if not isinstance(spec, dict):
                raise ValueError("Invalid field expectation")

            if "value" not in spec:
                raise ValueError("Missing expected value")

            if spec.get("state") not in (
                "extracted", "verified_blank"
            ):
                raise ValueError("Invalid expected state")

            if spec["state"] == "verified_blank":
                if (
                    spec["value"] is not None
                    or not key.startswith("comp.")
                    or ".adjustment." not in key
                ):
                    raise ValueError("Invalid blank expectation")

            elif spec["value"] is None:
                raise ValueError("Extracted value cannot be null")

            if "page" in spec:
                if not valid_page(spec["page"]):
                    raise ValueError("Invalid expected page")

            if "bbox" in spec:
                if not valid_bbox(spec["bbox"]):
                    raise ValueError("Invalid expected bbox")

                if "page" not in spec:
                    raise ValueError("Bounding box requires page")

    return reports


def percentage(numerator, denominator):
    if denominator == 0:
        return None

    return round(100 * numerator / denominator, 4)


def run_benchmark_v2(
    manifest,
    parse,
    measured,
    outcome,
    issue_matches,
):
    reports = validate_manifest(
        json.loads(manifest.read_text())
    )

    groups = defaultdict(
        lambda: dict(
            reports=0,
            runtimeMs=0,
            values=Counter(),
            critical=Counter(),
            page=Counter(),
            bbox=Counter(),
            combined=Counter(),
            provenanceCoverage=Counter(),
            provenanceErrors=Counter(),
            fields=defaultdict(Counter),
            unflaggedCriticalErrors=0,
        )
    )

    resolved_paths = set()
    fingerprints = set()

    for row in reports:
        path = (manifest.parent / row["pdf"]).resolve()

        if path in resolved_paths:
            raise ValueError("Duplicate PDF path")

        resolved_paths.add(path)

        if not path.is_file():
            raise ValueError("Missing benchmark PDF")

        fingerprint = pdf_fingerprint(path)

        if fingerprint in fingerprints:
            raise ValueError("Duplicate PDF content")

        fingerprints.add(fingerprint)

        start = time.perf_counter()
        result = parse(path)

        if (
            result.get("score", "missing") is not None
            or result.get("providerCalls") != 0
        ):
            raise ValueError("Offline safety invariant violated")

        group = groups[(row["vendor"], row["split"])]

        group["reports"] += 1
        group["runtimeMs"] += round(
            (time.perf_counter() - start) * 1000, 2
        )

        actual, states = measured(result)
        evidence = collect_evidence(result)

        for key, spec in row["expected"].items():
            value = actual.get(key)
            state = states.get(key)

            comparison = outcome(
                key in actual,
                value,
                state,
                spec["value"],
            )

            if (
                spec["state"] == "verified_blank"
                and state != "verified_blank"
                and comparison == "exact"
            ):
                comparison = "miss"

            group["values"][comparison] += 1
            group["fields"][key][comparison] += 1

            critical = critical_field(key)

            if critical:
                group["critical"][comparison] += 1

            cell = evidence.get(key) or {}

            combined_ok = comparison == "exact"
            provenance_ok = True

            if key != "comparableOrder":
                group["provenanceCoverage"]["eligible"] += 1

                if "page" in spec:
                    group["provenanceCoverage"]["page"] += 1

                if "bbox" in spec:
                    group["provenanceCoverage"]["bbox"] += 1

            if "page" in spec:
                page_ok = (
                    valid_page(cell.get("page"))
                    and cell["page"] == spec["page"]
                )

                group["page"][
                    "exact" if page_ok else "different"
                ] += 1

                combined_ok = combined_ok and page_ok
                provenance_ok = provenance_ok and page_ok

                if not page_ok:
                    group["provenanceErrors"]["page"] += 1

            if "bbox" in spec:
                bbox_ok = (
                    cell.get("page") == spec["page"]
                    and bbox_matches(
                        cell.get("bbox"),
                        spec["bbox"],
                    )
                )

                group["bbox"][
                    "exact" if bbox_ok else "different"
                ] += 1

                combined_ok = combined_ok and bbox_ok
                provenance_ok = provenance_ok and bbox_ok

                if not bbox_ok:
                    group["provenanceErrors"]["bbox"] += 1

            group["combined"][
                "exact" if combined_ok else "different"
            ] += 1

            if critical and not combined_ok:
                flagged = (
                    provenance_ok
                    and comparison != "exact"
                    and any(
                        issue_matches(key, issue)
                        for issue in result["issues"]
                    )
                )

                if not flagged:
                    group["unflaggedCriticalErrors"] += 1

    vendors = {}

    for (vendor, split), group in groups.items():
        group["accuracy"] = {}

        coverage = group["provenanceCoverage"]

        group["provenanceCoveragePercent"] = {
            "page": percentage(
                coverage["page"], coverage["eligible"]
            ),
            "bbox": percentage(
                coverage["bbox"], coverage["eligible"]
            ),
        }

        for category in (
            "values", "critical",
            "page", "bbox", "combined"
        ):
            counts = group[category]

            group["accuracy"][category] = percentage(
                counts["exact"],
                sum(counts.values()),
            )

        vendors.setdefault(vendor, {})[split] = group

    return dict(
        version=2,
        vendors=vendors,
        bboxTolerancePoints=2.0,
        providerCalls=0,
        hostedAiCostUsd=0,
    )
