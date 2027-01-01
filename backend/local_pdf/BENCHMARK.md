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

### Optional independent sample acceptance gate

Use the same private manifest with `--benchmark --independent-gate` to
check the proposed sample targets automatically. Normal benchmark mode is
unchanged. The gate exits 3 for insufficient coverage or unmet targets;
exit 2 still means invalid input or extraction failure. A gate result of
`sample_targets_met` applies only to the annotated sample, never production
readiness. It does not independently authenticate vendor identity or
annotation attestations.

Use the exact vendor labels `ACI` and `TOTAL`, two development reports and
at least one holdout for each, and include `"independentGroundTruth": true`
only after manual annotation from the source before running extraction.
Every report must be hash-pinned and include subject GLA, appraised value,
and comparable order. All applicable expected fields need source page
and bounds, including conflict sources. Each vendor needs annotated
positive and negative adjustments, printed zero and blank, a continuation
comparable, an inspection selection, and an independently reviewed
inspection abstention. If a layout/case is absent, report insufficient
coverage rather than manufacturing it. Two reports per vendor still
support the normal preliminary benchmark.

The gate evaluates development and holdout results separately, checks
integer counts rather than rounded percentages, and requires 100% critical
value and source accuracy, at least 99% overall and combined accuracy,
zero unflagged critical errors, and no failed negative controls, inspection
selections, or conflicts. It reports aggregate reason codes without PDF
names or extracted values. Production readiness and independent
attestation verification remain explicitly false.

Verification: 128 Python, 328 backend Node and 10 frontend tests passed
(466 total); frontend lint/build passed. A generated certification PDF
had four exact field/provenance measurements and zero hosted AI calls.
Normal benchmark mode exited 0; the same synthetic manifest exited 3
with the independent gate blocked. No real vendor sample was evaluated.

### Public TOTAL development sample — 2027-01-01

A second public, publisher-hosted redacted TOTAL report (25 pages; footer
identifies a la mode TOTAL) was evaluated offline:
https://homeappraisalsinc.com/wp-content/uploads/2014/09/Star-Island-Dr-Redacted.pdf
SHA-256: c5968532ac47a1d0ea089f74dd20a5a75254fa51a514604e3d1f56e6f4aa2757.

Before running extraction, 38 expected values were independently read
from the PDF: subject GLA, final opinion of value, order of seven
comparables (including two continuation pages), and five numeric fields
per comparable. The 35 comparable field source locations were annotated
at word level using physical pages 3, 8 and 9. No PDF, manifest or
property identifiers/values are committed.

Baseline: 38/38 values correct, 35/35 comparable field pages correct,
but only 7/35 value bounding boxes within two points. Some coordinate
field boxes included units, sign labels or adjacent financial values.
Adjusted price and gross adjustment percent sometimes shared one box.
The parser now binds numeric capture groups to physical PDF words,
keeping separate sign evidence where direction is inferred. The
benchmark now measures matching-value evidence within the consensus
source list instead of requiring a nonexistent top-level page/bbox;
it cannot borrow bounds from a different page. An additional annotation
of the subject GLA and reconciliation line source was included in the
second run, bringing source location coverage to 37/37 eligible fields.

After changes: 38/38 exact overall/critical/combined values, 37/37 exact
source pages and boxes, zero unflagged critical errors, seven comparable
identities, no fabricated blank slots, zero hosted AI calls, unscored.
The selected 38 fields of this one public development report do not
establish broader accuracy. Independent gate remains blocked; no
authorized ACI/TOTAL holdout has been evaluated. Public ACI demonstration
PDF links found in the Pennsylvania assessor training materials did not
return PDF bytes during this pass, so no ACI extraction claim is made.

Regression verification: 131 Python, 328 backend Node, 10 frontend
tests passed (469 total); frontend lint and build passed.
### Public ACI development sample — 2027-01-01

Recovered the migrated CCAP public training PDF from its WordPress media
catalog (the old training download link no longer resolves). This is a
16-page demonstration report whose footer explicitly identifies ACI:
https://www.pacounties.org/wp-content/uploads/2026/11/Module2ResidentialAppraisalReport.pdf
SHA-256: 3f367b674b8dbb3bf9f96f43fd06eb196a5c7230efd70109d7372367adaf43e3.

Manually annotated 18 expected values and 17 corresponding numeric
source locations before the first baseline extraction: subject GLA,
final opinion of value, ordered comparable identities, and five fields
per comparable (sales prices, GLA, signed net adjustments, adjusted
prices, and gross adjustment percentages). This report has three
comparables and no additional comparable grid. No source PDF, private
manifest, or property identifiers/values are committed.

Baseline on the preceding revision: 1/18 exact values, 0/17 exact
source pages/boxes, and 0/18 combined. The coordinate grid did not
recognize the ACI "COMPARABLE SALE NO." header, the first-page
above-grade label was joined in the text layer, and the reconciliation
amount was physically overlaid near its printed legal text rather than
on the same extracted line.

The parser now recognizes explicit numbered ACI headers, joined
above-grade labels, and a reconciliation amount attached to the
same physical anchored currency row followed by the effective-date
statement. Selected X signs in the coordinate net-adjustment row are
corroborated against signed percentages; a conflicting sign abstains.
Tests cover these ACI layout variations with generated, unrelated data.

After changes: 18/18 exact values and combined checks, 17/17 exact
pages and numeric boxes, zero unflagged critical errors, three
comparables, zero hosted AI calls. The report remains unscored.
These are narrow development-sample measurements, not vendor-wide
accuracy, an independently held-out validation, or production approval.
Further original ACI and TOTAL samples, continuation cases and
independent holdouts remain necessary for the acceptance gate.

Regression verification: 134 Python, 328 backend Node, and 10 frontend
tests passed (472 total); frontend lint and production build passed.

### ACI first-page improvement fields — 2027-01-01

Expanded the development benchmark of the same CCAP demonstration PDF
(hash above) with 30 separately annotated first-page field/value/source
expectations. Before extraction, identified the precise PDF words for
physical page 3, including numeric improvements, interior/exterior
materials, garage, driveway, carport, heating and amenity fields.

Baseline on the preceding revision: 6/30 exact values and source
locations; 24 missing improvement material/capacity fields. The ACI
form prints GENERAL DESCRIPTION in uppercase, shifts the right-column
header left, and capitalizes WoodStove differently. The parser now
recognizes the header case-insensitively, derives the right-column
boundary from a unique printed INTERIOR header within the expected
row and horizontal region, and locates capacity labels relative to
their associated parking row. It preserves a printed zero as zero.

After changes: 30/30 exact values, pages, bounding boxes, and combined
checks; zero unflagged critical errors; zero hosted AI calls. The
previously annotated REALVALS sample still reports garage capacity
two and carport capacity zero on physical page 3. A generated fixture
covers the uppercase header, shifted column, mixed-case woodstove,
and numeric parking values without using source property data.

Regression verification: 135 Python, 328 backend Node, 10 frontend
tests passed (473 total); frontend lint/build passed.

This is additional coverage of the same ACI development report, not
a second independent ACI report or holdout. No original sample,
manifest, identifiers, or extracted property data is committed. The
independent gate remains blocked pending further authorized vendor
originals; checkbox groups remain separately subject to validation.

### ACI rounded checkbox controls — 2027-01-01

On the same hash-pinned ACI demonstration PDF, manually annotated
47 distinct first-page improvement values (including unchecked boxes)
and their original printed box bounds on physical page 3 before
running the parser. The preceding revision missed all 47 values and
source locations. ACI draws these boxes as unfilled, closed rounded
outlines rather than native PDF rectangle objects. The improvement
extractors now opt into a conservative four-side/four-corner shape
test; only the verified outline is ignored when inspecting the
interior. Unknown glyphs, additional interior curves and multiple
selections still cause abstention. Header/label capitalization and
narrow parking label offsets are also handled.

Full PDF benchmark: 47/47 exact values, pages, bounding boxes and
combined checks (baseline 0/47); zero hosted AI calls. These are
development results, not independent holdout results. A separate
first-page consistency run yielded 21 matches and one IMP-007
warning: neither full nor partial basement was selected, despite a
positive reported basement area. This is a document-internal
inconsistency, not an appraisal-compliance finding. The warning
retains the original checkbox and reported-area evidence on page 3.

Four synthetic tests cover closed/open outlines, marked and unmarked
controls, unsupported marks and multiple selections. Full local
regression: 139 Python, 328 backend Node, 10 frontend tests passed
(477 total); frontend lint/build passed. No source PDF, manifest,
customer data, deployment, or main-branch changes. Independent
ACI/TOTAL acceptance remains blocked on further authorized reports.

### ACI neighborhood and site verification — 2027-01-01

On the same hash-pinned ACI development report, checked 38 printed
first-page values: 11 existing subject identification fields, 16
selected neighborhood/site controls, and 11 housing-age, housing-price
and land-use numeric fields. Independently annotated 27 checkbox or
numeric source boxes on physical page 3 before the full baseline run.
The alley ownership checkbox group was separately verified as unmarked,
not assumed to be public or private.

Baseline: 14/38 exact values, 16 ambiguous, seven missing and one
incorrect. In particular, the high housing age was printed as 10 but
extracted as 1 because the digit extended past the AGE heading-based
boundary. The reader now uses the first printed land-use row as the
column boundary. The terminal, separately positioned percentage in
the Other land-use cell can be extracted without its description.
Neighborhood and site groups opt into verified rounded outlines with
a narrowly scoped label alignment tolerance; unsupported marks still
cause abstention.

After changes: 38/38 exact values and combined checks, 27/27 annotated
pages and source boxes, zero unflagged critical errors and zero hosted
AI calls. On the separate hash-pinned REALVALS development sample,
all 28 existing neighborhood/site checkbox and neighborhood numeric
results (values, states and source bounds) remained unchanged from
the previous revision. Three generated regression tests cover rounded
group selection and uncertainty, blank alley ownership, right-aligned
ages and described land-use percentages.

Full local regression: 142 Python, 328 backend Node, 10 frontend tests
passed (480 total); frontend lint/build passed. No original PDF,
manifest or property data was committed. This is further development
coverage, not independent vendor acceptance or a production release.

### Subject and contract printed selections — 2027-01-01

Added conservative subject and contract choice extraction. The
occupancy, property rights, assignment type, prior offering, contract
analysis, seller of record, financial assistance, PUD and HOA frequency
controls are read only from uniquely located printed labels and
verified checkbox borders. A missing selection is not a negative
answer or an assumption about applicability. A true/false independent
PUD checkbox retains its original box evidence even when unchecked.

Benchmarked 13 manually annotated extracted values and bounding
boxes before and after the change on the two existing hash-pinned
development PDFs. ACI: 0/8 to 8/8; REALVALS TOTAL: 0/5 to 5/5.
All 13 values, physical source pages and bounds matched. Both
reports had an unmarked HOA frequency and the REALVALS refinance
report had unmarked contract-analysis, seller-of-record and
financial-assistance groups; checked separately as missing.
The ACI printed assignment is Purchase Transaction, whereas the
REALVALS printed assignment is Refinance Transaction. The parser
does not infer a transaction from narrative or from a blank contract.

Four generated tests cover native graphical and rounded textual
marks, multiple/unknown selections, blank groups and no inference.
The screen and print review now expose subject/contract evidence
in a collapsible section with physical pages and bounds; false,
blank, ambiguous and unverified remain distinct. One frontend
regression covers both render modes and older reports. Local regression:
146 Python, 328 backend Node, 11 frontend tests passed (485 total);
frontend lint and build passed. Both full PDF benchmarks used zero
hosted AI calls. This does not establish independent vendor accuracy,
agency compliance, browser/PDF-export verification or production
readiness. No source documents or source property data were committed.

A real ACI development-PDF Node-to-Python extraction and render-to-
static-markup smoke test also passed for both screen and print panel
modes (39.6 seconds including rendering, three comparables, null
risk score, zero hosted AI calls). This was not a browser or exported
PDF visual check.

### Compact subject/contract review presentation — 2027-01-01

Replaced the long subject/contract evidence list with a nine-row,
three-column Field / Reported value / Page table. Source coordinates
are collapsed under Source details on screen and retained in print;
unmarked and uncertain values remain explicit without implying risk
or compliance. The frontend suite passed (11/11), lint and build
passed. On the same ACI development PDF, the actual isolated upload,
saved-analysis browser view and PDF export passed; the rendered
430-pixel simulated phone viewport section was 340 pixels wide and
480 pixels high, without internal horizontal overflow. All nine rows
were visible in the section, bounds were concealed until disclosure,
and the exported PDF retained the printed values and exact bounds.
No parser, risk-policy, main, or production changes were made.

### Subject cross-page consistency — 2027-01-01

Compare explicit Fee Simple/Leasehold categories and total basement
square footage between the first page and the subject sales comparison
grid (including continuation pages). Preserve the original UAD basement
token, source page and bounds; do not confuse finished area with total
area. Unknown, qualified, ambiguous and same-page evidence abstains;
explicit zero is retained. A distinct mismatch produces a preliminary
yellow internal-consistency finding, with both source roles and values
visible in screen and print. It does not create a risk score.

Development evidence: ACI public sample matched both fields between
pages 3 and 4 (2/2); REALVALS TOTAL matched both fields between page 3
and pages 4 and 5 (4/4). Both remained unscored with zero hosted AI
calls. Synthetic tests cover discrepancies, abstention and explicit zero.
Full local regression: 150 Python, 329 backend and 12 frontend tests
passed (491 total); frontend lint and production build passed. These
development samples are not independent vendor holdouts. No source
reports were committed and no production release was made.

### Subject cross-page discrepancies: browser and PDF export — 2027-01-01

Added a genuine two-page synthetic PDF with a marked Fee Simple
checkbox and 1,524 sq ft basement on the first page, versus Leasehold
and 1,500 sq ft total basement in the continuation subject column.
The parser, worker, saved history, authenticated application browser,
and actual downloaded PDF preserved both reported values and source
pages (1 and 2) for exactly two yellow internal consistency findings.
The raw basement token and bounds were retained in the stored review.
The browser test expands Internal consistency review and validates
the exact evidence labels; PDF export checks the same visible values.
No score is produced and no hosted AI calls occur.

151 Python, 329 backend, and 12 frontend tests passed (492 total);
frontend lint/build and the full isolated PDF queue/browser/export
harness passed. The harness still verifies the existing one-cent
arithmetic discrepancy and denied access cases. Redis/BullMQ
transports and the hosted AI client are replaced only in the test
harness; actual live queue delivery was not validated. No production
deployment or independent vendor acceptance is implied.

### Cross-page subject identity and contract applicability — 2027-01-01

Cross-page checks now require exactly one recognized first-page record.
A PDF containing multiple first-page records explicitly abstains from
subject and site-area cross-page comparisons; valid same-page site
dimension checks remain available. The dashboard and PDF export show
the first-page record numbers and request separate report review.
Contract price checks require explicit purchase-transaction evidence on
the same page. Malformed amounts, counts, bathroom tokens and invalid
source geometry are not treated as reliable comparison evidence.

155 Python, 330 backend and 13 frontend tests passed (498 total);
frontend lint/build passed. The isolated PDF queue/browser/export
harness processed a real synthetic combined-report PDF and verified
the visible abstention and absence of cross-page discrepancy findings.
No hosted AI calls, independent vendor acceptance or production
deployment are implied.

### Comparable risk evidence and abstention — 2027-01-01

Multiple identified first-page records now block all preliminary
comparable risk evaluations, not just cross-page consistency checks.
The extracted source values and within-comparable arithmetic evidence
remain available for review. The saved result, application screen
and exported PDF explicitly state that comparable risk checks were
not assessed. A known comparable header must agree with the physical
field page and comparable identifier; a verified, disputed cross-page
subject site area cannot serve as a risk comparison denominator.

155 Python, 333 backend and 13 frontend tests passed (501 total).
Frontend lint/build and the full isolated browser/PDF queue harness
passed on separate runs. A concurrent run earlier exceeded the queue
test's 30-second budget and one PDF export returned HTTP 500;
the serial reruns passed without changing production export limits.
The test-only queue harness timeout is bounded at 90 seconds for
slower shared workers. No hosted AI calls, live queue verification,
independent vendor acceptance or production release are implied.

### Compare Homes per-field assessment status — 2027-01-01

Compare Homes and the Flags coverage section now share the same seven
supported preliminary checks. Comparable headers show assessed coverage
and major/minor counts; supported cells explicitly show Major, Minor,
Checked (no internal threshold exceeded), or Not assessed. Other rows
remain source-only. Missing, contradictory, duplicate or unavailable
saved coverage cannot become a clean check. Legacy quality and condition
each count once only when both mapped backend fields were assessed.
The downloadable PDF uses the same statuses; none assert compliance.

155 Python, 333 backend and 13 frontend tests passed (501 total);
frontend lint/build and the isolated browser/PDF queue harness passed.
The synthetic browser run checked exact comparable coverage and major
findings under a custom internal threshold, then confirmed standard
threshold GLA checks and abstention on arithmetic-disputed adjustments.
An actual screenshot was captured from the synthetic app. Independent
vendor acceptance, live queue verification and production deployment
remain outside this evidence.

### Fannie Mae legacy comparable policy reference — 2027-01-01

A separately versioned advisory review includes Selling Guide B4-1.3-09
and B4-1.3-08 references and exact source evidence. The indicated Sales
Comparison Approach value is checked against the verified adjusted price
range, not the final reconciled appraisal value; missing or ambiguous
evidence abstains. The minimum closed comparable count and older-sale
commentary are explicitly not assessed pending additional validation.
No fixed net/gross percentage is labeled a policy violation.

155 Python, 337 backend and 14 frontend tests passed (506 total).
Frontend lint/build and the isolated browser/PDF queue harness passed.
A synthetic contiguous three-comparable Form 1004 PDF reported a
$299,000 indicated approach value and $295,000 adjusted prices.
The stored review, browser, and PDF show the reference, observed range,
exact pages, review status and unscored result. The first browser attempt
lacked the local Chrome binary; after installing the pinned browser the
full harness passed. No hosted AI, production deployment or independent
vendor acceptance is implied.

### Reported settled-sale count — 2027-01-01

The same Fannie Mae advisory review now distinguishes complete UAD 2.6
settled-sale entries from active, contract, withdrawn and expired listings.
Unverified status is kept separate; source page and physical cell bounds
are retained. The reported count does not certify distinct eligible
transactions, applicable exceptions, effective-date chronology or narrative
support. The age check remains explicitly not assessed.

The synthetic three-entry fixture printed two settled statuses (one
unknown contract date) and one active listing. The stored review, actual
signed-in dashboard and exported PDF correctly showed two reported closed,
one non-closed and zero unverified, with a review request and source
pages. Missing, malformed and wrong-page status evidence, unsupported
context and ambiguous numbering were regression-tested. 156 Python,
341 backend and 14 frontend tests passed (511 total), as did frontend
lint/build and the full isolated browser/PDF queue harness. The real
vendor holdout requirement remains open. No hosted AI or production
deployment occurred.

### Comparable age review — 2027-01-01

The Fannie Mae 12-month preference now uses a uniquely sourced
certification effective date with an exact normalized match of complete
subject-address components from the independent first-page record.
The submission or signature date does not substitute. Settlement month
precision is respected: the exact 12-month and same-month boundaries,
future dates and unresolved status are not classified. Reported older
sales prompt human review of the rationale, never an automatic violation.

The synthetic end-to-end report has a 2026-12-10 effective date on page
4, a 2025-10 settled sale on page 2, a 2026-11 settled sale on page 2 and
an active listing on page 3. Stored review, browser and downloaded PDF
show the source date, one older and one recent reported sale, and exact
source pages. Ambiguous, duplicate, unrelated and invalid certification
date evidence abstains. All 157 Python, 345 backend and 14 frontend
tests passed (516 total), as did frontend lint/build and the full
isolated browser/PDF queue harness. Narrative sufficiency, independent
vendor validation and production verification remain open. No hosted AI
calls or production deployment occurred.

### Comparable proximity reporting — 2027-01-01

The selected Fannie Mae policy review now checks reported positive
mileage and compass direction using same-page physical source fields.
A distance without direction requests human review. Unsupported or
zero distance descriptions, missing fields and ambiguous source identity
abstain. No maximum mileage, actual straight-line calculation or market
comparability determination is implied.

The synthetic queue fixture shows two reported distances with direction
and one without, preserving the exact 1.12-mile source in the saved
review, real history dashboard and exported PDF. The complete isolated
harness, 158 Python, 349 backend and 14 frontend tests (521 total),
frontend lint and build passed. Independent vendor acceptance remains
open; no hosted AI or production deployment occurred.

### Comparable data and verification source review — 2027-01-01

Under B4-1.3-07 the advisory evaluation distinguishes two reported
source fields from an explicitly bounded blank, a recognized placeholder
or generic public-records data-source entry. Unextracted or ambiguous
source fields and unknown sale status are kept unverified. Only explicitly
reported settled entries are included; actual independence, reliability
and sufficiency are not established.

The end-to-end synthetic fixture includes a populated MLS and deed record,
a generic public-records entry and physically blank verification field.
The stored review, dashboard and PDF show the exact source text, explicit
blank and source page, without treating a listing as closed. 159 Python,
353 backend and 14 frontend tests passed (526 total), along with frontend
lint/build and the complete isolated browser/PDF queue harness. No hosted
AI or production deployment; independent vendor holdouts remain required.
