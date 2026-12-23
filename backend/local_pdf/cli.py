"""Print local extraction JSON. Use --benchmark for aggregate-only evaluation."""
import argparse
import json
import sys
import time
from collections import Counter, defaultdict
from pathlib import Path

from parser import parse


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
        states.update({f"{prefix}adjustment.{i}": e["status"] for i, e in enumerate(c["adjustments"], 1)})
    counts = Counter(c["number"] for c in result["comparables"])
    if any(count > 1 for count in counts.values()):
        states["comparableOrder"] = "contradictory"
    for number, count in counts.items():
        if count > 1:
            prefix = f"comp.{number}."
            for key in fields:
                if key.startswith(prefix):
                    states[key] = "contradictory"
    return fields, states


def benchmark(manifest):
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
            if state in ("contradictory", "ambiguous"):
                outcome = state
            elif k not in actual:
                outcome = "miss"
            else:
                outcome = "exact" if a == value else "miss" if a is None else "different"
            group["fields"][field][outcome] += 1
            if outcome in ("different", "miss", "ambiguous", "contradictory") and not result["issues"]:
                group.setdefault("unflaggedDifferences", Counter())[field] += 1
    return dict(vendors=vendors, providerCalls=0, hostedAiCostUsd=0)


def main():
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("path", type=Path)
    args.add_argument("--benchmark", action="store_true")
    opts = args.parse_args()
    try:
        print(json.dumps(benchmark(opts.path) if opts.benchmark else parse(opts.path), indent=2))
    except Exception as error:
        print(json.dumps(dict(status="review_required", score=None, error=type(error).__name__, providerCalls=0)))
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
