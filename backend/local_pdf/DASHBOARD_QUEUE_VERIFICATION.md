# Saved dashboard and authenticated export verification

2026-12-31, independent cloud workspace; no production credentials, private
reports, paid AI, main merge or deployment.

The saved-history table now explicitly shows **Not Scored / Review Required**
for completed unscored local-PDF reports, retains these reports in the review
filter, and does not turn the unknown Fair Housing state into a colored
concern marker. Pending/error reports are not newly classified as reviewed.

Validation used the real upload endpoint, real worker processor and local
Python parser, real persistence queries against an isolated PGlite database,
real login/session and history routes and the built original frontend. The
BullMQ/Redis transport was substituted with a synthetic in-memory queue and
the hosted AI SDK with a rejecting stub (zero calls). Account overview was
stubbed; live PostgreSQL, Redis scheduling and production integration are
not claimed.

Actual browser verification (Chrome headless shell):
- Signed in with a synthetic owner, opened History, and confirmed the
  unscored review label and retention when filtering for review.
- Opened the stored report, checked original Compare Homes with source
  comparable identities 1, 2, 4 (no fabricated 3), Review Flags with field
  bounds and Fair Housing Not assessed; no false clean language.
- Clicked Download Report; real ownership-checked POST export generated
  an actual PDF from the persisted row through the real signed print-data
  endpoint. PDF text contains Not Scored, Not assessed and source bounds.
- Different user and anonymous export requests failed (403 and 401);
  a report token presented for a different ID failed (403).
- Existing queue harness assertions verified account ownership, policy
  context, frozen custom thresholds, historical persistence, default
  thresholds for new uploads, failure and credit behavior. No live billing
  or account settings changed.
- Full regression: 116/116 Python, 323/323 backend Node, 7/7 frontend
  (446 total), frontend lint and production build passed. The separate
  queue/browser integration harness passed as well.

Reproduce after building the frontend, installing Python/Node dependencies,
Puppeteer-compatible Chrome and pdftotext:
```
cd backend
node --experimental-test-module-mocks validation/pdfQueueHarness.mjs --browser
```
Set PUPPETEER_EXECUTABLE_PATH to the installed executable if necessary.
The normal harness can still run without --browser.

Independent ACI/TOTAL text-layer exports, broad holdout and full field-level
accuracy, validated narrative extraction and production release remain open.

## Follow-up: check coverage and history CSV

The screen and PDF now show coverage for each actual comparable, including
the seven supported preliminary checks and their checked/not-checked lists.
Legacy quality and condition count once each; missing or ambiguous saved
coverage is disclosed without inventing checks. No numerical risk score or
compliance conclusion is inferred from these counts.

The ownership-scoped history CSV explicitly separates scored, completed
unscored, and unfinished analyses. Fair Housing "Not assessed" and "Not
available" are separate from assessed risk levels. Scored flag totals are
blank when no scored flag counts exist; preliminary flags are not counted
as scored flags. The original column layout remains unchanged.

Verified using the same isolated real queue/browser flow: coverage matches
the saved result for each comparable; the downloaded PDF includes coverage;
the authenticated history CSV contains Not assessed and Completed Without
Score, with blank scored flag totals. 116 Python, 325 backend Node, and 8
frontend tests passed (449 total), plus lint/build, zero hosted AI calls.

## Follow-up: explain arithmetic discrepancies

New parser results preserve the expected calculated value, reported PDF
value, signed difference (reported minus expected), comparable identity and
source page for adjusted price, net adjustment, gross adjustment percentage
and price per square foot discrepancies. Screen and PDF warnings use
English labels, exact decimal formatting and explicit source-review language;
older saved warnings without values say Unavailable rather than inventing
a calculation. Gross percentage differences are expressed in percentage points.
Warnings are not compliance or a numerical risk score.

Actual synthetic second upload with reported adjusted sale price $295,000.01
versus expected $295,000.00 reproduced the one-cent discrepancy on
comparables 1, 2 and 4. The real authenticated history dashboard and
downloaded PDF displayed Comp #4 / page 2 and both values plus +$0.01.
The original successful upload and access-denial tests also passed.
119 Python, 328 backend and 9 frontend tests passed (456 total), along
with frontend lint/build and the separate queue/browser harness. Zero
hosted AI calls; production and main unchanged.

## Follow-up: Compare Homes source mismatch cells

The same saved arithmetic warning is now displayed directly inside the
matching comparable/field cell on screen and in the report PDF. The
English label shows the source page, expected, reported, and signed
difference without replacing the reported cell value or converting an
extraction issue into a risk finding. Ambiguous comparable identities
and duplicate same-field warnings remain in the full evidence panel,
not assigned to a potentially incorrect cell. Subject-only issues
remain in the evidence panel.

The real queue/browser flow verified the one-cent warnings appear only
for Comp #1, #2 and #4 in the adjusted sale price row on screen; the
downloaded PDF contains three complete source mismatch cards, including
page 2 for Comp #4. Additional frontend regression cases test all four
arithmetic warning types, percentage point differences, absent and
duplicate comparable identities, and screen/print parity. 119 Python,
328 backend and 10 frontend tests passed (457 total), plus lint/build
and the separate browser/queue harness. No hosted AI calls. Independent
ACI/TOTAL benchmarks and narrative coverage remain unverified.
