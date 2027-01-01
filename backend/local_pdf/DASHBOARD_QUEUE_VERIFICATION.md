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
