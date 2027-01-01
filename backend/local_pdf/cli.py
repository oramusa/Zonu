"""Print local extraction JSON. Use --benchmark for aggregate-only evaluation."""
import argparse
import json
from io import BytesIO
import sys
import time
from collections import Counter, defaultdict
from pathlib import Path

from parser import parse



def benchmark_evidence_state(cell):
    """Distinguish verified blank cells from missing evidence."""
    import math

    if not isinstance(cell, dict):
        return "missing"

    status = cell.get("status", "missing")

    if status in ("ambiguous", "contradictory"):
        return status

    bbox = cell.get("bbox")
    page = cell.get("page")

    valid_bbox = (
        isinstance(bbox, (list, tuple))
        and len(bbox) == 4
        and all(
            type(v) in (int, float)
            and math.isfinite(v)
            for v in bbox
        )
        and bbox[0] >= 0
        and bbox[1] >= 0
        and bbox[0] < bbox[2]
        and bbox[1] < bbox[3]
    )

    valid_page = type(page) is int and page > 0

    if (
        status == "missing"
        and cell.get("value") is None
        and isinstance(cell.get("raw"), str)
        and not cell["raw"].strip()
        and valid_bbox
        and valid_page
    ):
        return "verified_blank"

    if status == "extracted":
        if cell.get("value") is None:
            return "missing"

    return status


def measured(result):
    fields = {k: result[k]["value"] for k in ("subjectGla", "appraisedValue")}
    fields["comparableOrder"] = [c["number"] for c in result["comparables"]]
    for c in result["comparables"]:
        prefix = f'comp.{c["number"]}.'
        for key, e in c["fields"].items():
            fields[prefix + key] = e["value"]
        for i, e in enumerate(c["adjustments"], 1):
            fields[f"{prefix}adjustment.{i}"] = e["value"]
    states = {k: result[k]["status"] for k in ("subjectGla", "appraisedValue")}
    for c in result["comparables"]:
        prefix = f'comp.{c["number"]}.'
        states.update({prefix + k: e["status"] for k, e in c["fields"].items()})
        states.update({f"{prefix}adjustment.{i}": benchmark_evidence_state(e) for i, e in enumerate(c["adjustments"], 1)})
    counts = Counter(c["number"] for c in result["comparables"])
    if any(count > 1 for count in counts.values()):
        states["comparableOrder"] = "contradictory"
    for number, count in counts.items():
        if count > 1:
            prefix = f"comp.{number}."
            for key in fields:
                if key.startswith(prefix):
                    states[key] = "contradictory"

    # First-page evidence must not silently overwrite
    # conflicting or repeated form pages.
    first_pages = result.get("firstPageEvidence", [])

    for page_fields in first_pages:
        for key, cell in page_fields.items():
            name = f"firstPage.{key}"

            if name in fields:
                fields[name] = None
                states[name] = "contradictory"
                continue

            fields[name] = cell.get("value")
            states[name] = cell.get("status", "missing")

    # Additional comparable evidence.
    for comp in result["comparables"]:
        prefix = f'comp.{comp["number"]}.'

        for key, cell in comp.get("descriptions", {}).items():
            name = prefix + "description." + key

            fields[name] = cell.get("value")
            states[name] = (
                "contradictory"
                if counts[comp["number"]] > 1
                else cell.get("status", "missing")
            )

        cell = comp.get("grossAdjustmentPercent")

        if isinstance(cell, dict):
            name = prefix + "grossAdjustmentPercent"

            fields[name] = cell.get("value")
            states[name] = (
                "contradictory"
                if counts[comp["number"]] > 1
                else cell.get("status", "missing")
            )

    cell = result.get("indicatedSalesComparisonValue")

    if isinstance(cell, dict):
        fields["indicatedSalesComparisonValue"] = cell.get("value")
        states["indicatedSalesComparisonValue"] = cell.get(
            "status", "missing"
        )

    from benchmark_v2 import inspection_candidates
    for key, candidates in inspection_candidates(result).items():
        if len(candidates) != 1:
            fields[key] = None
            states[key] = "contradictory"
        else:
            cell = candidates[0]
            fields[key] = cell.get("value") if isinstance(cell, dict) else None
            states[key] = cell.get("status", "missing") if isinstance(cell, dict) else "missing"

    return fields, states



def benchmark_outcome(present, actual, state, expected):
    """Compare values without treating missing evidence as correct."""
    if not present:
        return "miss"

    if state in ("ambiguous", "contradictory"):
        return state

    if state == "verified_blank":
        return "exact" if expected is None else "miss"

    if state == "missing":
        return "miss"

    if state not in ("extracted", None):
        return "miss"

    if actual is None:
        return "miss"

    if type(actual) is not type(expected):
        return "different"

    return "exact" if actual == expected else "different"



def benchmark_issue_matches(key, issue):
    """Require explicit field-level attribution."""
    if not isinstance(issue, dict):
        return False

    code = issue.get("code")
    field = issue.get("field")
    comparable = issue.get("comparable")

    if code not in (
        "missing_value",
        "contradictory_value",
        "contradictory_values",
    ):
        return False

    if not isinstance(field, str) or not field:
        return False

    if key.startswith("comp."):
        parts = key.split(".", 2)

        if len(parts) != 3:
            return False

        if not parts[1].isdigit():
            return False

        return (
            type(comparable) is int
            and comparable == int(parts[1])
            and field == parts[2]
        )

    if comparable is not None:
        return False

    return field == key


def benchmark(manifest):
    data = json.loads(manifest.read_text())

    if isinstance(data, dict):
        from benchmark_v2 import run_benchmark_v2

        return run_benchmark_v2(
            manifest,
            parse,
            measured,
            benchmark_outcome,
            benchmark_issue_matches,
        )

    vendors = defaultdict(lambda: dict(reports=0, runtimeMs=0, fields=defaultdict(Counter), issues=Counter(), statuses=Counter()))
    for row in json.loads(manifest.read_text()):
        start = time.perf_counter()
        result = parse(manifest.parent / row["pdf"])
        if result.get("score", "missing") is not None or result.get("providerCalls") != 0:
            raise ValueError("Offline benchmark safety invariant violated")
        group = vendors[row["vendor"]]
        group["reports"] += 1
        group["runtimeMs"] += round((time.perf_counter() - start) * 1000, 2)
        group["issues"].update(i["code"] for i in result["issues"])
        group["statuses"][result["status"]] += 1
        actual, states = measured(result)
        for k, value in row["expected"].items():
            field = ".".join(k.split(".")[2:]) if k.startswith("comp.") else k
            a = actual.get(k)
            state = states.get(k)
            outcome = benchmark_outcome(
                k in actual, a, state, value
            )
            group["fields"][field][outcome] += 1
            if outcome in (
                "different", "miss", "ambiguous", "contradictory"
            ):
                group.setdefault(
                    "totalDifferences", Counter()
                )[field] += 1

                flagged = any(
                    benchmark_issue_matches(k, issue)
                    for issue in result["issues"]
                )

                bucket = (
                    "flaggedDifferences"
                    if flagged
                    else "unflaggedDifferences"
                )

                group.setdefault(
                    bucket, Counter()
                )[field] += 1
    return dict(vendors=vendors, providerCalls=0, hostedAiCostUsd=0)


def main():
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("path", type=Path, nargs="?")
    args.add_argument("--stdin", action="store_true", help="Read a bounded PDF from standard input without writing a source file")
    args.add_argument("--benchmark", action="store_true")
    args.add_argument("--independent-gate", action="store_true",
                      help="Check V2 ACI/TOTAL sample acceptance targets; exit 3 if blocked")
    opts = args.parse_args()
    if opts.stdin == (opts.path is not None):
        args.error("Specify exactly one PDF path or --stdin")
    if opts.stdin and opts.benchmark:
        args.error("--stdin cannot be used with --benchmark")
    if opts.independent_gate and not opts.benchmark:
        args.error("--independent-gate requires --benchmark")
    try:
        if opts.stdin:
            limit = 15 * 1024 * 1024
            content = sys.stdin.buffer.read(limit + 1)
            if len(content) > limit or not content.startswith(b"%PDF-"):
                raise ValueError("Invalid or oversized PDF input")
            result = parse(BytesIO(content))
        else:
            result = benchmark(opts.path) if opts.benchmark else parse(opts.path)
        if opts.independent_gate:
            from benchmark_v2 import validate_manifest
            from benchmark_gate import independent_gate
            reports = validate_manifest(json.loads(opts.path.read_text()))
            result["independentGate"] = independent_gate(reports, result)
        print(json.dumps(result, indent=2))
        if opts.independent_gate and result["independentGate"]["status"] == "blocked":
            return 3
    except Exception as error:
        print(json.dumps(dict(status="review_required", score=None, error=type(error).__name__, providerCalls=0)))
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
