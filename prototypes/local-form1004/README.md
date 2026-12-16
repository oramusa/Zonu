# Local Form 1004 extraction pilot

Standalone prototype based on AppraisalIQ PR #9 head
ed47ad4a8a734b8efc5b93bd0962a82377c45432. The draft targets that branch so
its diff is limited to the pilot. No hosted AI, network clients, model keys,
OCR, production files, scoring, upload/queue integration or fallback.
No code from Tonbert/bracket was used.

Sources: AppraisalIQ's existing legacy field contract and review safeguards;
the [public legacy government Form 1004](https://www.reginfo.gov/public/do/DownloadDocument?objectID=4389501)
and [joint legacy UAD field guidance](https://sf.freddiemac.com/content/_assets/resources/pdf/requirements/uadreqs.pdf).
These inform field semantics, not vendor layout certification.

## Run

From this directory, use Python 3.10+:

    python3 -m venv .venv
    .venv/bin/pip install -r requirements.txt -r requirements-test.txt
    .venv/bin/python -m unittest -v
    .venv/bin/python cli.py /private/report.pdf
    .venv/bin/python cli.py --benchmark /private/manifest.json

Dependency installation can require network access or a local wheel cache.
Extraction and benchmarking are offline after installation. Keep PDF inputs,
manual expected values and per-report JSON output outside the repo. The
directory ignores PDF and JSON files as an extra precaution. Ordinary CLI
output contains source text; benchmark output is aggregate-only.

Example private benchmark manifest (money, area and adjustments use normalized
decimal strings, null means a manually verified blank):

    [{"pdf":"authorized-01.pdf","vendor":"ACI","expected":{
      "subjectGla":"1850","appraisedValue":"305000","comparableOrder":[1,2,3,4],
      "comp.1.salePrice":"300000","comp.1.grossLivingArea":"1700",
      "comp.1.netAdjustment":"-5000","comp.1.adjustedValue":"295000",
      "comp.1.adjustment.1":"-5000","comp.1.adjustment.2":null
    }}]

Use separate vendor labels for ACI and TOTAL; adjustment indices are
one-based physical row order. Manually verify and label every target field,
including each comparable's identity/order and each signed cell. Report
sample count, exact matches, misses, differences, ambiguous or contradictory
values, issue counts and elapsed extraction time by vendor. An unlisted
expected field is excluded from the denominator. The benchmark rejects results with a non-null score or a nonzero/missing
providerCalls count. Duplicate comparable numbers are counted as contradictory
rather than allowing the last occurrence to overwrite the benchmark outcome.
Non-exact outcomes in reports with no issues are counted separately; this is a
report-level indicator, not proof that every incorrect field was warned about.
Provider calls and provider charges are zero; local compute is not costed here.

## Supported geometry and boundaries

The parser requires visible ruled tables, a Feature/Subject/numbered
Comparable header, an independently labeled split adjustment column and
identifiable sale, GLA, net and adjusted-price rows. It reads located cells
and preserves printed comparable number and physical order. A continuation
must independently meet the same geometry. Duplicate indices trigger review.
The subject grid GLA is compared across grids and against explicitly labeled
summary lines when present. Final value requires a supported explicit label or an anchored legacy reconciliation amount;
an indicated approach value is never substituted. Final/subject summary
bounding boxes are line-level; grid evidence uses cell bounds, in PDF points
from the top left. Arithmetic checks compare sale plus net against adjusted
price, and line sum against net when every recognized line is numeric or blank.
Blank cells contribute nothing to arithmetic but retain missing evidence;
ambiguous cells prevent the sum check.

Blank and zero remain distinct. An unreadable number, unsupported grid or
nonzero net total with no text sign is not inferred. Checkbox-only sign marks,
unruled/fragmented grids, many legacy final-value variants, blank template
columns and scanned supplemental pages require further vendor-specific
validation. An entirely textless PDF returns ocr_needed. Mixed pages without
words are flagged for review. Score is always null, including on
extracted_for_review; the latter means this prototype found no selected
inconsistencies, not that the report is ready for production scoring.

Limits: 24 MiB input, 40 pages, and per-page word/edge limits. These local limits
are not a sandbox; keep this pilot off untrusted upload routes. For integration,
map independently validated evidence into AppraisalIQ's existing validation and
Review required path, and preserve its PDF worker, scoring, permissions, exports,
billing and UAD handling. Do not activate any hosted fallback in local mode.

## Demonstrated coverage

One synthetic, two-page ruled-grid benchmark was compared to 21 manually specified
expectations: all matched (subject/final/order 3, comparable sale/GLA/net/adjusted
price 12, adjustment cells 6); observed extraction ~44 ms in this environment.
The synthetic tests also cover contradictory GLA, incorrect adjusted price,
duplicate comparable numbers, image-only input, and a benchmark run with socket
creation forbidden. No ACI or TOTAL report was available here. Do not interpret
this benchmark as supporting either vendor’s layouts or real-world accuracy.
Next evidence needed for **each** vendor: authorized de-identified digital
samples with true legacy reconciliation wording, multiple page grids, signed
adjustments (including sign boxes) and manual expected values.

## CI and release gate

The isolated branch workflow runs synthetic tests only. A startup failure or
missing run is not a test pass. If CI cannot start, run the commands above on
a trusted local machine at the exact PR head and record the commit and output.
Do not enable the upload route until the synthetic suite and authorized vendor
benchmarks pass and resource isolation is independently tested. No hosted AI
fallback is permitted in the local-only mode.
