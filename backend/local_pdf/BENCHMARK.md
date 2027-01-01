# AppraisalIQ Offline Form 1004 Benchmark V2

## Features

- Deterministic field accuracy measurement
- Critical field classification
- Blank versus zero verification
- Field-level error attribution
- Source page and bounding box verification
- Vendor-specific accuracy statistics
- SHA-256 duplicate PDF detection
- Development and holdout separation
- Provenance coverage statistics

## Usage

python cli.py /private/path/manifest.json --benchmark

## Safety

- Zero hosted AI calls
- Reports remain unscored
- Production parser unchanged
- Private PDFs and manifests remain outside Git

## Proposed acceptance targets

- Critical field accuracy: 100%
- Overall field accuracy: at least 99%
- Source page accuracy: 100%
- Unflagged critical errors: zero

## Limitations

- Bounding box tolerance: two PDF points
- SHA-256 detects byte-identical duplicates only
- Independent ground truth must be manually verified
- Independent vendor accuracy remains unverified
- Development PDF coverage: 894 measurable fields
- Automated regression tests: 57


## Conflict-aware expectations

Benchmark V2 supports contradictory subject GLA and
appraised value expectations.

Successful conflict validation requires:

- Null resolved value.
- Contradictory extraction status.
- Exact one-to-one source value and page matching.
- Bounding box matching when independently specified.
- Field-specific contradiction issue.

Conflict sources are reported separately from standard
provenance metrics.

Verification:
- 75 automated tests passed.
- 16 independently reviewed field expectations passed
  on one development report.
- Two conflicting GLA sources correctly identified.
- Zero hosted AI calls.
- Production parser unchanged.

Development results do not establish independent vendor
accuracy or production readiness.

## Independent ACI / TOTAL intake checklist

Use two or three authorized, de-identified original text-layer Form 1004
exports **per vendor**. Confirm vendor identity independently (not inferred
from filename or parser output). Preserve layout, selectable text, and physical
page numbering while redacting; never commit original reports, manifests, or
extracted values. Reserve one unique report per vendor as a holdout if three
are available. The public REALVALS development example is not a holdout.

1. Assign stable anonymous IDs and split before running extraction.
2. Calculate SHA-256 **after redaction** and record `expectedSha256` in each
   report entry; the benchmark checks the fingerprint before parsing.
3. Independently record field values, physical page indexes (1-based), and
   source-cell bounds in PDF points (x0, top, x1, bottom). Review positive and
   negative adjustments, printed zeros vs actual blank cells, continuation
   comparables, certification choices/dates, and contradictory source values.
   Do not build ground truth from the parser's own JSON.
4. Run from this directory:
   `python cli.py /private/path/manifest.json --benchmark`
5. Review vendor and split results separately. Require critical value and
   combined provenance accuracy of 100%, overall values >=99%, page accuracy
   100%, zero unflagged critical errors, and successful negative controls.
   Report independently annotated field coverage and source-location coverage
   alongside percentages; a narrow sample cannot establish broad accuracy.
   `pinnedReports` counts hash-pinned inputs, not independently certified data.
   Hashes detect byte-identical copies, not semantically duplicated reports.

### Inspection-specific expectations

New V2 keys (positive extraction requires physical page and bounding box):
- `certification.inspection.subjectInspectionType`
- `certification.inspection.subjectInspectionDate`
- `certification.inspection.comparablesInspectionType`
- `certification.inspection.comparablesInspectionDate`

An inspection type requires `selection` with independently verified checkbox
page and bounds; optionally include the raw mark. An inspection date can
include the same selection when the layout has explicit options. Example
**synthetic only**, not a vendor annotation or real property:

```json
{
  "certification.inspection.subjectInspectionType": {
    "state": "extracted",
    "value": "Exterior from street",
    "page": 2,
    "bbox": [316, 225, 529, 234],
    "selection": {"page": 2, "bbox": [316, 225, 324, 233], "raw": "X"}
  },
  "certification.inspection.subjectInspectionDate": {
    "state": "extracted",
    "value": "2026-12-01",
    "page": 2,
    "bbox": [430, 240, 475, 249],
    "selection": {"page": 2, "bbox": [316, 225, 324, 233], "raw": "X"}
  }
}
```

For separately reviewed ambiguous, unmarked, or explicitly no-inspection
situations where a type/date should not be recovered, use
`{"state":"not_extracted","value":null}` on the appropriate inspection field.
This negative-control check rejects populated values (including duplicates)
and is counted in `negativeControls`, not extraction accuracy. If a unique
no-inspection checkbox is selected, expect its explicit type and use the
negative control for its date. The target is zero false assertions, not
confirmation that an inspection occurred.

`inspectionSelections` reports exact and different checkbox evidence; a
correct value with the wrong selection location or mark fails combined
accuracy. Duplicate inspection source fields fail exact extraction rather
than silently overwriting. Inspection comparisons are internal benchmark
checks, not compliance determinations. Synthetic tests validate the harness;
independent ACI/TOTAL field-level accuracy remains pending actual authorized
vendor reports.

### Verification (2026-12-31)

- 116/116 Python regression tests (eight additional inspection benchmark
  cases); 323/323 backend Node and 7/7 frontend tests, 446 total.
  Frontend lint and production build passed in the isolated cloud workspace.
- Actual CLI invocation on an independently annotated, generated synthetic
  certification fixture: one hash-pinned report, four exact inspection
  field/value/page/bounds comparisons, four exact selected checkbox comparisons,
  zero unflagged critical errors and zero hosted AI calls.
- Negative controls catch incorrect selected checkbox location/mark,
  duplicate certificates, and unexpected populated values. A SHA-256
  mismatch blocks extraction before parsing.
- No independent ACI/TOTAL files were available for this pass; no vendor
  accuracy or holdout result is claimed. Production was not changed.
