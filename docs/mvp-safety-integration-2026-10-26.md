# AppraisalIQ MVP safety integration — 26 October 2026

For the subsequent PR #4 final review, small fixes and Mac verification plan,
see [27 October pre-merge review](pr4-premerge-review-2026-10-27.md).
The test counts below are the historical 26 October implementation results.

## Scope and version

Repository: `oramusa/Zonu`. Branch: `codex/mvp-safety-integration-20261026`.
Base main, rechecked during this work: `d5a689d8a71d4ae67dc0b26a4518378ab8150401`.
PDF branch / PR #3 head, rechecked: `c1d665ae14e96a961977db9414612ba9d59a32a5`.
PR #3 was open/draft, unmergeable (`dirty`); comparison showed 7 commits ahead
and 7 behind main. It has not been merged, closed or modified by this work.
The code version accompanying this document is the reproducible integrated
version; its exact commit is the containing GitHub commit/PR head.

Work ran in an isolated checkout assembled from commit-pinned, blob-hash-checked
source snapshots. The user's Mac checkout, local changes and other branches
were untouched. A large unchanged cross-reference CSV was not materialized;
publication uses the original main Git tree so this file is preserved unchanged.
No customer data, live DB, subscriptions, account entitlements, pricing, email,
paid model calls, migration execution, merge or deployment was involved.

## Before / after

| Verified problem | Before, reproduced on main | After |
|---|---|---|
| Claiming a recipient address | Signup alone revealed an existing share in both shared-history endpoints | Database queries require `email_verified_at` AND `verified_email = email`; client `emailVerified` input is ignored |
| Team plan bypass | Zero-capacity Individual got 402, self-upgraded, then got a completed UAD analysis with 200 and no subscription | All intake paths enforce server-held capacity regardless of self-service plan name; Team/organizational Team creation grants no uploads |
| Incomplete model output | Repaired JSON without subject GLA produced score 0 / approve | Critical missing/invalid/contradictory evidence produces null score, review, and `assessment.status = insufficient-data` throughout result/history/PDF/CSV |
| Split code versions | Main had policy/provenance; PR #3 had PDF corrections | Necessary PR #3 hunks were integrated individually; main policy/provenance retained |

The three initial regressions in `backend/test/mvpSafety.test.js` were added
before the fixes and all three failed on current main. They pass after the fixes.

## Email ownership and sharing

- Added nullable `users.verified_email` and `users.email_verified_at`, and hashed,
  expiring, single-use `email_verifications`. No existing account is automatically
  verified. Old users retain access to their own reports.
- Authenticated `POST /api/auth/request-email-verification` sends to the account's
  database email only. Tokens have 256 bits of randomness, SHA-256 storage, a
  one-hour expiry, and a fragment URL (`/verify-email#token=...`). Links are not
  logged or returned by the API. Provider errors cannot echo credentials.
- `POST /api/auth/verify-email` requires the authenticated requesting account and
  atomically consumes its matching unexpired token. New requests invalidate older
  links. Another account cannot consume a token; concurrent/replayed consumption
  succeeds once only.
- An email-change DB trigger clears ownership verification, invalidates old
  verification links and increments auth_version. Old sessions no longer work.
- Both incoming-history queries and `isSharedWithUser` check server-stored proof.
  Owner-only analysis polling/export and scoped owner print tokens remain
  owner-only. Verification does not confer owner privileges. Recipient removal
  immediately removes subsequent incoming-history access.
- The UI provides request/confirm controls and clears the URL fragment. Mail
  transport was mocked in tests; real mailbox delivery remains unverified.

## Capacity and billing

Inspection found fresh Individual accounts get zero included uploads. The
existing Individual subscription webhook grants five; the existing overage
constant is 600 cents. Administrative invoiced provisioning and its bulk
estimated-cost constant (20 cents/file) already exist. This change introduces
no price, free allowance, Stripe product or paid Team subscription definition.

PDF single/batch-mode, UAD single/multi-upload and `/bulk` PDF/sub-ZIP paths
cannot skip capacity based on a Team/Enterprise plan string. The existing
Individual restriction on the separate Bulk tab/API is preserved. Self-service
Team accounts can use only their already-recorded included grants/credits;
plan selection itself changes none of these. Active administrator-provisioned
invoiced access remains a distinct server-side contract workflow.

`checkAndConsumeUpload` locks the account row and checks active status. It can
reserve N files atomically: included capacity first, then the existing credit
amount. Insufficient capacity rolls back the whole transaction. This replaces
the old per-file bulk compensation loop, avoiding partial consumption/refund
races. The existing invoiced bulk credit gate remains in place.

**Failure/refund boundary:** a capacity-rejected batch leaves counters and
credits unchanged. The repository did not automatically refund a successfully
reserved upload after provider failure or invalid processing; this change does
not invent such a policy. A completed unscored AI analysis also remains a used
upload. Failed-provider and post-reservation refund policy is a separate business
decision; no live balance was adjusted. PGlite's serialized adapter exercises
real SQL transactions but is not a multi-process PostgreSQL contention benchmark.

## Extraction, scoring and property scope

Necessary PR #3 changes include independent PDF subject-grid fields, Site/GLA
consistency, independently printed price-rate checks, blank-column handling,
packed-code/date-safe comparisons, negative values and deterministic displayed
flags/summaries. Cooling/energy source differences are preserved for review,
not silently overwritten. Weights and numeric risk thresholds are unchanged.

Invalid evidence now completes with a persisted unscored review result rather
than triggering another paid extraction retry or becoming 100/reject. JSON
repair and model `max_tokens` termination explicitly require review even if
surviving numeric fields are internally consistent. Actual provider/operational
errors keep the existing error/retry behaviour.

The scoreability minimum is an internal residential comparison requirement,
not a GSE/FHA eligibility rule: positive appraised value, usable normalized
subject living area, and at least one priced comparable with usable living area.
The XML mapper already normalizes single-family, condo, coop, manufactured and
2–4 unit living-area bases; all six repository fixtures remain scoreable. Extra
XML listing/reference properties without a closed sale price are not treated
as failed PDF extraction. The legacy PDF path is the existing 1004 extraction
profile; its source-rate/row-consistency requirements are separate from XML.
Subject purchase/grid price, site size, bedroom/basement/ADU fields are not
universally mandatory; legitimate zero bedrooms/adjustments are not missing data.
Other PDF form types have not been independently validated or newly certified.

Risk null is displayed as **Not scored / source review required** with the same
assessment notice on screen and PDF. History and CSV retain null rather than
coercing it to zero. Batch/history badges use the saved server recommendation.
Historical stored analyses were not rewritten or rescored.

## Preserved features

Main's `submissionPolicy.js`, `fhaSubmissionPolicy.js`, `policyReview.js`,
`uadMapping.js`, `uadIngestion.js`, `zipExtract.js`, `auth.js`, `sessionCookie.js`,
FHA proposed profile and dependency lockfiles remain unchanged. This preserves
GSE/FHA separation, direct-Seller exception context, advisory policy findings,
provenance, authentication and ZIP boundaries. Proposed FHA rules stay disabled.
Imported PDF functions call main's `attachPolicyReview` after finalization in
both queue and batch-poller paths. Prompt version is now
`legacy1004-extraction-v2`; prompt/scoring source hashes continue to be recorded.

This is not a claim of complete official schema validation, UCDP/EAD acceptance,
FHA certification, legal compliance or production readiness.

## Verification performed today

Environment: isolated Linux, Node 24.22.1, PGlite, synthetic credentials/data.
AI, queue transport and email were mocked; no Stripe operation was performed.

| Check | Result |
|---|---|
| Initial three main regressions | 3 failed before fixes |
| Integrated backend `npm test` | 337 passed, 0 failed, 0 skipped |
| Integrated frontend `npm test` | 5 passed, 0 failed |
| Frontend `npm run lint` / `npm run build` | Both passed |
| `npm run test:auth-browser` | Real Chromium login/cookie/reload/logout/reset/print smoke passed |
| `node validation/reportPresentationSmoke.mjs` | Real print/PDF presentation smoke passed |
| `node --experimental-test-module-mocks validation/mvpFlowSmoke.mjs` | Browser PDF/ZIP upload → real HTTP/SQL → history → verified sharing/revocation → actual PDF/CSV passed |
| Extra capacity checks in flow smoke | Team and Teams could not bypass `/analyze`, `/uad`, `/bulk`; rejected 2-file reservation retained quota; four UAD sub-ZIPs consumed four rights |
| PDF inspection | Real scored/unscored PDFs generated, text checked with pdftotext, first pages rasterized and visually inspected; negative -54600 retained |
| Whitespace / protected-file comparison | `git diff --check` clean; listed protected modules/lockfiles unchanged |

The environment blocks full Chrome's singleton Unix socket. The complete flow
smoke therefore uses **real Chromium headless-shell**, provided through the
existing `__setBrowserForTesting` seam; production export/print-data/rendering
handlers remain real. Production's default full-Chrome startup still needs
verification in the target runtime. No browser workaround was added to
production configuration.

Tests cover hashed/expired/replaced/replayed/wrong-account verification tokens,
email changes and session invalidation, failed delivery without credential leak,
idempotent migration without legacy verification, concurrent capacity requests,
existing included/credit capacity, missing accounts, genuine zero/optional values,
six XML property fixtures, repaired/truncated output and the existing policy,
Fair Housing, export and ZIP regressions. Older tests requiring 100/reject for
missing data were deliberately updated to the requested null/review semantics;
comparison tests gained neutral complete area fixtures so their original
threshold assertions remain meaningful. No tests were deleted or skipped.

## Release prerequisites — not performed

1. Review the draft PR and migration. Apply
   `backend/db/migrations/20261026_email_verification.sql` in an authorized
   environment **before** the matching backend is released. It is idempotent;
   do not replace it with an auto-verified backfill.
2. Configure the existing `RESEND_API_KEY`, `AUTH_EMAIL_FROM`, `FRONTEND_URL`
   (HTTPS in production). No new secret/feature flag is required. Verify actual
   sender/domain delivery separately with permission.
3. Deploy frontend and backend together only after separate authorization;
   existing incoming recipients must verify once. Own-report access remains.
4. Validate default Chrome/Redis/worker/PostgreSQL in the target environment.

## Remaining MVP evidence / decisions

- Independent extraction accuracy on a varied, authorized real 1004 source-PDF
  set remains a launch blocker. Synthetic mocked extraction is not provider
  accuracy evidence; internally consistent wrong values can still pass.
- Real email delivery and target-runtime full Chrome/Redis/Postgres operation
  remain to be verified. Live subscriptions were not inspected or changed.
- Final provider retention/training-use terms and unfinished customer legal
  disclosures remain a separate launch preparation item.
- No decision is needed to prevent the three bypasses. Define any future paid
  Team offering and post-reservation failure/refund policy separately; this PR
  neither grants a new free tier nor changes prices.
- Human-review history, new XML export and institutional governance remain
  separate work. The earlier code-only Stripe webhook idempotency observation
  is not fixed or claimed tested by this scoped change.

## Changed files by responsibility

- Ownership: `backend/db/schema.sql`, new verification migration,
  `backend/src/emailVerification.js`, `authEmail.js`, `routes/auth.js`,
  shared-access queries in `db.js`, `frontend/src/EmailVerification.jsx`.
- Entitlements: `backend/src/db.js`, `routes/analyze.js`, `routes/uad.js`,
  `routes/bulk.js`; no Stripe or price configuration changed.
- PDF/scoring integration: `backend/src/analysisAssessment.js`,
  `pdfExtractionValidation.js`, `pdfAnalysisResult.js`, `aiAnalysis.js`,
  `scoring.js`, `queue.js`, `bulkPoller.js`, `scripts/recoverOrphanedBatch.js`.
- Consistent display: `frontend/src/App.jsx`, `ReportPrint.jsx`,
  `AssessmentNotice.jsx`, `BatchResultsPanel.jsx`, `reportHelpers.js`.
- Regression/validation: new `backend/test/mvpSafety.test.js`, imported PDF,
  presentation and field-type tests; updated auth/cross-path/scoring/policy-route
  fixtures; `backend/validation/pdfQueueHarness.mjs`, `run.js`, new
  `mvpFlowSmoke.mjs`, imported `reportPresentationSmoke.mjs`; new frontend safety
  tests. See the PR Files view for the exact complete list.
- Documentation: this report, `CLAUDE.md`,
  `backend/validation/README.md`, imported `docs/pdf-extraction-consistency.md`.
