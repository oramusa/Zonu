# PDF/XML reconciliation v1 — implementation boundary

Follow-up: [controlled source adapter](source-evidence-adapter.md) corrects effective-date binding, records v1.1 and adds an opt-in reviewed-profile UAD path. The original v1 scope and receipts below are historical.

This change is stacked on PR #7 (1675e0b60c8fc49f952fb314d08eca1a330870be).
No provider calls, production data changes, migration or scoring-weight changes.

## Implemented

fieldReconciliation.js defines three explicit canonical meanings: subject above-grade
finished area, appraisal effective date and final opinion of market value. Input
adapters must supply PDF and XML evidence records with identical reportId and basis.
Each record includes value, rawValue (field excerpt only), unit, documentId, method,
methodVersion and source location (page for PDF, xmlPath for XML). No coordinates,
XML mappings or confidence values are inferred. source-located is the adapter's
claim of a source location, not independent certification of the text or extraction.
An OCR confidence score without that evidence cannot establish agreement.

Comparison statuses: VERIFIED (agreement only), MISMATCH, MISSING_PDF, MISSING_XML,
NOT_COMPARABLE and REVIEW_REQUIRED. USD and area units ft2/m2 are supported;
only explicit ISO calendar dates are accepted. Ambiguous dates/units require review.
Missing and zero are separate. Zero agreeing with zero is cross-format agreement,
not a valid appraisal value; existing scoreability validation still applies.
Comparable rows, multi-unit aggregate GLA and adjustments are not mapped in v1.
Unsupported fields never silently verify. No rounding beyond 1e-6 ft2 conversion
arithmetic is treated as agreement.

finalizePdfAnalysis(parsed, {sourceEvidence}) recomputes reconciliation from separate
trusted adapter input, binds PDF evidence to actual fields used by scoring, and feeds
unresolved comparisons into the existing insufficient-data path (null score/review).
AI-supplied fieldReconciliation is discarded. Matching evidence does not change
scoring weights or bypass PDF completeness checks. The evidence panel uses the same
PolicyReviewPanel in screen and print; it escapes source text and labels missing
locations unavailable. Existing CSV handling retains null score; no new CSV columns.

## Not yet activated / important limits

Existing single PDF, UAD ZIP and bulk routes do NOT yet supply sourceEvidence.
Therefore this PR is a tested adapter boundary and report presentation foundation,
NOT automatic reconciliation of arbitrary uploaded PDF/XML files. It makes no new
paid extraction call. The current model extractor does not reliably return field page
locations, and the XML mapper's single-unit and multi-unit GLA meanings differ.
Do not fabricate locations or blindly reuse all mapped GLA values to activate it.
A later scoped adapter needs actual PDF/source evidence and official versioned XML
path mappings, including document identity matching. That activation remains open.
No server endpoint accepts client-provided verification assertions in this change.
The adapter argument must not be populated directly from model JSON or user claims.
Report content remains sensitive; only minimum field excerpts should be supplied.

Tests cover 1850/1850 and 1850/1580, signs, missing/zero, unit conversion, invalid
dates, non-equivalent GLA meanings, report identity, unsupported comparable mappings,
missing evidence, forged model verification, evidence/score binding and unchanged
scores on full agreement. Frontend SSR covers escaping and screen/print evidence.
Synthetic XML paths in these tests are intentionally fixtures, not official UAD paths.
Existing integration/browser tests do not certify a new live extraction pipeline.

## Rollout / remaining work

Review #4 → #5 → #6 → #7 → this PR in order, retargeting only after upstream merge.
Keep live customer/provider checks, PostgreSQL and actual PDF accuracy separate.
Add a labeled appraisal benchmark and source-backed adapters before enabling any
new upload workflow. No claim of 99.5% extraction accuracy, full provenance coverage,
regulatory compliance or UCDP acceptance is made here.

## Current validation receipts

Backend: 393 tests, 391 passed, zero failed, two skipped (real PostgreSQL and
optional official XSD bundle). The official download returned HTTP 403 on this
run, so no new official-schema test pass is claimed. Focused reconciliation:
11/11 passed. Frontend: 8/8 passed with test concurrency=1, lint/build passed.
An earlier concurrent frontend run failed the new SSR test; the isolated and
serial full frontend runs passed without relaxing assertions. Do not infer an
identified root cause from that rerun alone.

Fresh audit: backend two package findings (fast-xml-parser low, qs moderate);
frontend three package findings (minimatch moderate propagated to ESLint and
@eslint/config-array). These were not fixed or suppressed in this focused PR;
no npm audit fix/force or dependency update was run. The earlier zero-audit
snapshot is not today's result. Review/remediate these in a separate dependency
change before customer release.

Existing synthetic real-headless-shell browser PDF/ZIP intake → HTTP/PGlite history
→ verified sharing/revocation → rendered PDF/CSV flow passed after installing the
matching browser. AI/mail/worker transport were mocked. The new evidence panel was
SSR-tested; that existing browser flow does not yet supply reconciliation evidence.
Initial browser attempt lacked the cached binary and failed before execution;
the subsequent run above passed. No prior run is presented as a new environment pass.
