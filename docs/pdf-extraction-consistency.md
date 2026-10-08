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
