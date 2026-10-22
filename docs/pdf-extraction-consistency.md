# PDF extraction consistency guard — 2026-10-07

Observed failure: PDF extraction confused comparable Site (land area) with Gross
Living Area, producing incorrect GLA findings and scores. A separate model-written
flag asserted that a 23.6% gross adjustment exceeded 25%.

## Changes

- The shared PDF prompt separates Site/GLA rows and comparable columns. It requires
  copying the printed Sale Price/Gross Liv. Area rate independently, not computing
  a replacement rate from the extracted GLA.
- Before scoring, each PDF comp requires a positive sale price, GLA and reported
  price/sq ft. Price/GLA must agree with that rate within max($1/sq ft, 1%). This
  is an extraction tolerance, not a scoring weight or business threshold.
  Missing/ambiguous values, duplicate comp numbers or contradictory rows fail the
  analysis. Nothing is silently corrected or inferred. Subject GLA and appraised
  value must be present. A source form without a usable printed rate needs manual
  review; this guard deliberately does not guess one.
- The single-upload and Batch API boundaries validate extraction. Worker, batch
  poller, recovery script and validation harness share one finalizer. Rejected
  extraction is not automatically retried by BullMQ, avoiding repeated paid calls.
- The Flags tab and exported report receive the existing scoring engine's actual
  flags instead of model-written quantitative claims. Existing scoring weights,
  thresholds and Fair Housing computation are unchanged. Listing status receives
  a deterministic display-only check, with no new score weight. Arbitrary AI
  contextual findings are no longer displayed as validated structural findings.
- Existing saved analyses are not rewritten. Old results require a new upload;
  merely opening a history entry does not run the new checks.

## Limits

The guard compares model-extracted fields, not independently read PDF pixels.
If the model misreads multiple fields consistently or invents a matching rate,
arithmetic can still pass. Subject GLA has no independent source check here.
Results are labelled `consistency-checked`, never source-verified. This mitigates
the observed failure; it does not establish that PDF extraction is fully reliable.
Independent source-grounded verification and a varied real PDF set remain launch
blockers. Signature completeness and other former AI-only contextual findings
are not independently verified by this guard.

## Verification and local retest

246 backend tests pass, including 12 synthetic tests covering both API paths,
Site/GLA swaps, no inferred repair, missing/ambiguous rates, rounding, valid equal
Site/GLA, correct GLA differences, deterministic 23.6% yellow flags and listing
status. No customer PDF or identifying source content is committed.

No live Anthropic call was made: credentials are unavailable here. Restart the
backend, worker and any batch poller after updating local code, then re-upload the
original PDF. Compare each comp's Site, GLA, sale price, price/sq ft and adjustments
with its source column. If extraction contradicts the source, stop; do not call it
verified. Download the new report and check the same values/flags there. Keep real
PDFs and extracted JSON in the ignored backend/validation/fixtures and output paths.

## Blank form columns follow-up

User retesting exposed unused comparable columns being extracted as properties.
The prompt now omits unused columns and the shared validation boundary removes
only rows whose non-metadata fields are empty or whose amount/area/adjustment
fields contain zero defaults. Any address, property detail, unknown value or
nonzero amount retains the row and its required-field checks. Original comparable
numbers are preserved. All-blank output still fails. 250 backend tests pass,
including single/batch extraction and scoring-equivalence regression coverage.
The live source-PDF retest remains pending.

## Field-type scoring follow-up

The live four-comparable retest confirmed correct GLA values and removed the
false 23.6%-exceeds-25% claim, but surfaced existing scoring-type errors.
Only scalar quantity fields now enter relative-percentage arithmetic; dates,
packed basement/room codes and other categorical strings retain contextual
mismatch handling, with no fabricated numerical percentage. Date mismatches
remain minor source-review notes, not a new elapsed-sale-age policy. Age
explanations use the existing absolute year gaps. Fireplace zero/None aliases
match, while positive counts remain distinct. Zero numeric values are preserved.
Subject Location and Effective Date of Data Source(s) must come from their
actual subject grid references, rather than a neighborhood name or appraisal
effective date. Missing references are not invented. Subject packed basement
can be copied separately from the Improvements narrative. Weights and numeric
thresholds are unchanged; corrected field handling can change resulting scores.
255 backend tests pass. Live re-extraction with these new reference fields is
still pending. Historic saved scores/results are unchanged.

## Energy grid reference and Fair Housing disclosure follow-up

The next live test confirmed scalar/date/code fixes but the Improvements energy
value still differed from the source subject grid. PDF extraction now copies
subjectEnergyEfficientItems independently from the subject Sales Comparison
grid. That reference takes precedence for grid comparison without overwriting
the separately extracted Improvements value or hardcoding a customer value.
Absent grid references retain the legacy fallback; live extraction accuracy
remains to be checked.

Screen and printed reports now explain that language indicators can add risk
penalty points and direct users to Summary for applied points. The universal
no-match disclosure is replaced with wording applicable to either matched or
unmatched text. This changes presentation only, not Fair Housing weights,
thresholds, detection or decision policy.

Validation: 256 backend tests, frontend lint/build and synthetic Chromium
authentication/print/PDF smoke checks pass. No real PDF/API extraction was
performed from this workspace. A fresh user upload is still required.

## Source-review follow-up (2026-10-21)

Manual comparison of one user-provided scanned source PDF, live comparison
screens and the exported report confirmed the corrected Site/GLA separation,
four populated comparable columns, subject energy grid reference, adjustment
signs and the 23.6% gross-adjustment value. This is a single-document spot check,
not validation of all fields or a varied PDF set. No customer files or identifying
source material are committed.

Remaining defects found in that review prompted these changes:

- Copy subject View, Design and the lower prior-sale-history Data Source(s)
  independently; scoring/display now consume those subject references instead
  of hardcoded blanks. Clarify the source-table/date instructions for subject
  and comps. Absent cells stay absent; there is no borrowed or hardcoded repair.
- Interpret bathroom full.half notation as separate counts, not a decimal
  quantity. Differing counts produce contextual minor review notes rather than
  false percentage claims. This can change scores, including on the XML path
  which emits the same count notation; weights and global thresholds are unchanged.
- Replace the approving headline's "few small things" claim with actual high/
  medium flag counts and label its recommendation as a lower aggregate score
  band. Do not change the saved recommendation or historical scores.
- Wrap long comparable cells in print mode and format displayed price rates
  with currency-per-area units. Use field-specific legend wording rather than
  claiming all red cells mean more than 10% difference.

Validation: 260 backend tests, frontend lint/build, synthetic Chromium print/PDF
presentation checks and visual review of the synthetic PDF. New tests are in
`backend/test/scoringFieldTypes.test.js`, `backend/test/reportPresentation.test.js`
and `backend/validation/reportPresentationSmoke.mjs` (run after frontend build).
Fresh real-source extraction after these prompt/mapping changes is still required.
Do not relabel arithmetic consistency as independent source verification.
Old stored extraction/explanations remain unchanged; reopening/exporting a saved
analysis can reflect new presentation, but does not re-extract or re-score it.

## Description/adjustment boundary follow-up

The next real-source retest confirmed the subject references, bathroom count
explanation, rate units and wrapped print text. It also exposed a new column
error: a zero-dollar adjustment beside a blank Rooms Below Grade description
was extracted as the description and generated a false review flag.

The prompt now explicitly separates every comparable DESCRIPTION cell from its
adjacent dollar ADJUSTMENT cell, including additional-comparable pages. A bare
numeric Rooms Below Grade value now fails PDF validation before scoring on both
single and batch API paths. It is not silently deleted, converted to None or
treated as a verified room count. Legitimate bare numeric room descriptions
also require source review under this conservative guard; explicit descriptive
text, packed codes and blank cells remain intact. Other internally consistent
model column errors can still pass: this guard is not pixel-grounded verification.
No score weights, XML ingestion or stored historical results are changed.

The print legend now belongs to the repeating comparison-table header instead
of a trailing block, preventing it from creating its own final page. Screen
placement is unchanged. The synthetic print harness checks the header placement.

Validation: 263 backend tests and frontend lint/build pass. Fresh real-source
extraction with this latest boundary rule remains pending; do not reuse an old
saved extraction as evidence that the updated prompt worked.
React server-rendered markup checks pass for print-header-only legend placement,
unchanged screen placement and long-value wrapping. The updated Chromium smoke
could not run in this session: the browser binary was missing and its download
failed at the network proxy. Final pagination must be checked in a fresh export
on the user's Mac; do not claim this latest PDF layout is browser-verified yet.

## Independent subject grid sources follow-up

The first source document's targeted retest passed the latest column-boundary
checks and no longer exported a legend-only page. A second real scanned appraisal
then exposed subject price/appraisal conflation and mismatched source sections
in HVAC, garage and Other comparisons. These are correctness issues; neither
the previous score nor the PDF path as a whole is source-validated.

PDF extraction now copies subjectSalePrice, subjectPricePerSqft,
subjectHeatingCooling, subjectGarageCarport and subjectOtherFeatures separately
from the subject comparison grid. Appraised value and Improvements values remain
independent and unchanged. PDF scoring/table/chart use those grid references;
missing PDF references stay missing rather than borrowing from other sections
or calculating a printed rate from the appraised value. Adjusted-value comparisons
still use the appraised value. Legacy/XML inputs without explicit new references
retain their existing fallback behavior; weights and thresholds are unchanged.

If either subject grid price or printed rate is present, both must be usable and
their arithmetic must agree with subject GLA within the existing rate tolerance.
Both can be blank on non-purchase forms. This remains consistency checking, not
independent source verification, and internally consistent errors can still pass.

An explicit central-air/No Air contradiction between extracted Improvements and
subject grid produces a display-only source-conflict note with both readings.
Neither source is overwritten. This note adds no scoring points; correcting the
comparison inputs can still change the score. Other wording differences are not
automatically declared conflicts. Stored extraction and historical scores are
not rewritten.

Validation: 269 backend tests pass, covering independent prices/rates/features, no fabricated missing
references, source conflicts without extra score penalties, subject rate failures,
single/batch paths, and legacy fallback compatibility. Frontend lint/build and
React-rendered chart/table checks pass. Fresh source extraction/export with the
latest fields is still required on the Mac; no live provider call was made here.
The Chromium check remains unavailable in this session after its browser download
failed; the updated synthetic print harness includes these regression assertions.
