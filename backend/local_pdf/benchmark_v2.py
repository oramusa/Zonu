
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


INSPECTION_FIELDS = frozenset(
    "certification.inspection." + key for key in (
        "subjectInspectionType", "subjectInspectionDate",
        "comparablesInspectionType", "comparablesInspectionDate",
    )
)


def inspection_candidates(result):
    """Keep all occurrences so duplicate source pages cannot pass by overwrite."""
    candidates = defaultdict(list)
    for cert in result.get("certificationEvidence", []):
        for name, cell in cert.get("inspectionFields", {}).items():
            key = "certification.inspection." + name
            if key in INSPECTION_FIELDS:
                candidates[key].append(cell)
    return candidates


def critical_field(key):
    if key in INSPECTION_FIELDS:
        return True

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

    for key, cells in inspection_candidates(result).items():
        for cell in cells:
            add(key, cell)

    return evidence



def source_matches_for_spec(key, cell, spec):
    """Resolve an annotation against a real source of the same consensus value.

    Consensus fields retain a list of sources rather than a top-level
    page/bbox. Never combine a page from one source with bounds from another.
    """
    if key not in ("subjectGla", "appraisedValue", "indicatedSalesComparisonValue"):
        return [cell]
    if "evidence" not in cell:
        return [cell]  # Single source representation used in older results.
    if cell.get("status") != "extracted" or cell.get("value") != spec["value"]:
        return []
    return [source for source in cell.get("evidence", [])
            if isinstance(source, dict) and source.get("status") == "extracted"
            and source.get("value") == spec["value"]]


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

    if key in INSPECTION_FIELDS:
        return True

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



def validate_conflict_spec(key, spec):
    if key not in ("subjectGla", "appraisedValue"):
        raise ValueError("Unsupported conflict field")

    if spec["value"] is not None:
        raise ValueError("Conflict value must be null")

    if "page" in spec or "bbox" in spec:
        raise ValueError("Use source-level provenance")

    sources = spec.get("sources")

    if not isinstance(sources, list) or len(sources) < 2:
        raise ValueError("Conflict requires multiple sources")

    values = set()

    for item in sources:
        if not isinstance(item, dict):
            raise ValueError("Invalid conflict source")

        value = item.get("value")

        if not isinstance(value, str) or not value.strip():
            raise ValueError("Invalid conflict source value")

        if not valid_page(item.get("page")):
            raise ValueError("Invalid conflict source page")

        if "bbox" in item and not valid_bbox(item["bbox"]):
            raise ValueError("Invalid conflict source bbox")

        values.add(value)

    if len(values) < 2:
        raise ValueError("Conflict requires distinct values")


def conflict_source_matches(expected, actual):
    return (
        isinstance(actual, dict)
        and actual.get("status") == "extracted"
        and actual.get("value") == expected["value"]
        and valid_page(actual.get("page"))
        and actual["page"] == expected["page"]
        and (
            "bbox" not in expected
            or bbox_matches(actual.get("bbox"), expected["bbox"])
        )
    )


def conflict_matches(key, spec, cell, issues, issue_matches):
    if not isinstance(cell, dict):
        return False

    if cell.get("status") != "contradictory":
        return False

    if "value" not in cell or cell["value"] is not None:
        return False

    actual = cell.get("evidence")

    if not isinstance(actual, list):
        return False

    expected = spec["sources"]

    if len(actual) != len(expected):
        return False

    # Require one-to-one source matching.
    def match(index, remaining):
        if index == len(expected):
            return not remaining

        return any(
            conflict_source_matches(expected[index], item)
            and match(
                index + 1,
                remaining[:i] + remaining[i+1:]
            )
            for i, item in enumerate(remaining)
        )

    if not match(0, actual):
        return False

    return any(
        isinstance(issue, dict)
        and issue.get("code") in (
            "contradictory_value",
            "contradictory_values",
        )
        and issue_matches(key, issue)
        for issue in issues
    )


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

        if "expectedSha256" in row and (
            not isinstance(row["expectedSha256"], str)
            or not re.fullmatch(r"[0-9a-fA-F]{64}", row["expectedSha256"])
        ):
            raise ValueError("Invalid expected PDF SHA-256")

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

            if spec.get("state") == "contradictory":
                validate_conflict_spec(key, spec)
                continue

            if spec.get("state") == "not_extracted":
                # Independent negative controls are deliberately excluded from
                # the normal extraction accuracy denominator.
                if (key not in INSPECTION_FIELDS or spec["value"] is not None
                        or any(k in spec for k in ("page", "bbox", "selection"))):
                    raise ValueError("Invalid inspection abstention expectation")
                continue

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

            if key in INSPECTION_FIELDS:
                if not isinstance(spec["value"], str) or not spec["value"].strip():
                    raise ValueError("Inspection extraction requires a value")
                if "page" not in spec or "bbox" not in spec:
                    raise ValueError("Inspection extraction requires source location")
                if key.endswith("Type") and "selection" not in spec:
                    raise ValueError("Inspection type requires selected checkbox evidence")

            if "selection" in spec:
                selected = spec["selection"]
                if (key not in INSPECTION_FIELDS or not isinstance(selected, dict)
                        or not valid_page(selected.get("page"))
                        or selected["page"] != spec.get("page")
                        or not valid_bbox(selected.get("bbox"))
                        or ("raw" in selected and not isinstance(selected["raw"], str))):
                    raise ValueError("Invalid selected checkbox expectation")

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
            pinnedReports=0,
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
            conflicts=Counter(),
            conflictSources=Counter(),
            inspectionSelections=Counter(),
            negativeControls=Counter(),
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

        if "expectedSha256" in row and fingerprint != row["expectedSha256"].lower():
            raise ValueError("Benchmark PDF fingerprint does not match annotation")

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
        if "expectedSha256" in row:
            group["pinnedReports"] += 1
        group["runtimeMs"] += round(
            (time.perf_counter() - start) * 1000, 2
        )

        actual, states = measured(result)
        evidence = collect_evidence(result)
        inspection = inspection_candidates(result)

        for key, spec in row["expected"].items():

            if spec["state"] == "not_extracted":
                # Do not accept a hidden contradictory duplicate as a safe
                # abstention; any populated value or extracted status fails.
                candidates = inspection.get(key, [])
                safe = all(
                    isinstance(cell, dict)
                    and cell.get("value") is None
                    and cell.get("status") in ("missing", "ambiguous", "contradictory")
                    for cell in candidates
                )
                label = "exact" if safe else "different"
                group["negativeControls"][label] += 1
                group["fields"][key]["negative_" + label] += 1
                if not safe:
                    group["unflaggedCriticalErrors"] += 1
                continue

            if spec["state"] == "contradictory":
                cell = evidence.get(key) or {}

                matched = (
                    key in actual
                    and actual[key] is None
                    and states.get(key) == "contradictory"
                    and conflict_matches(
                        key, spec, cell,
                        result["issues"], issue_matches
                    )
                )

                label = "exact" if matched else "different"

                group["values"][label] += 1
                group["fields"][key][label] += 1
                group["combined"][label] += 1
                group["conflicts"][label] += 1

                group["conflictSources"]["expected"] += len(
                    spec["sources"]
                )

                if matched:
                    group["conflictSources"]["verified"] += len(
                        spec["sources"]
                    )

                if critical_field(key):
                    group["critical"][label] += 1

                    if not matched:
                        group["unflaggedCriticalErrors"] += 1

                continue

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
            sources = source_matches_for_spec(key, cell, spec)

            if key != "comparableOrder":
                group["provenanceCoverage"]["eligible"] += 1

                if "page" in spec:
                    group["provenanceCoverage"]["page"] += 1

                if "bbox" in spec:
                    group["provenanceCoverage"]["bbox"] += 1

            if "page" in spec:
                page_ok = any(
                    valid_page(source.get("page"))
                    and source["page"] == spec["page"]
                    for source in sources
                )

                group["page"][
                    "exact" if page_ok else "different"
                ] += 1

                combined_ok = combined_ok and page_ok
                provenance_ok = provenance_ok and page_ok

                if not page_ok:
                    group["provenanceErrors"]["page"] += 1

            if "bbox" in spec:
                bbox_ok = any(
                    source.get("page") == spec["page"]
                    and bbox_matches(source.get("bbox"), spec["bbox"])
                    for source in sources
                )

                group["bbox"][
                    "exact" if bbox_ok else "different"
                ] += 1

                combined_ok = combined_ok and bbox_ok
                provenance_ok = provenance_ok and bbox_ok

                if not bbox_ok:
                    group["provenanceErrors"]["bbox"] += 1

            if "selection" in spec:
                expected_selection = spec["selection"]
                selected = cell.get("selectionEvidence") or {}
                selection_ok = (
                    isinstance(selected, dict)
                    and selected.get("status") == "extracted"
                    and selected.get("value") is True
                    and valid_page(selected.get("page"))
                    and selected["page"] == expected_selection["page"]
                    and bbox_matches(selected.get("bbox"), expected_selection["bbox"])
                    and ("raw" not in expected_selection
                         or selected.get("raw") == expected_selection["raw"])
                )
                group["inspectionSelections"]["exact" if selection_ok else "different"] += 1
                combined_ok = combined_ok and selection_ok
                provenance_ok = provenance_ok and selection_ok
                if not selection_ok:
                    group["provenanceErrors"]["selection"] += 1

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
