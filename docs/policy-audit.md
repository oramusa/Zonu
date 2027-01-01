# AppraisalIQ UAD 3.6 policy audit — 2026-10-05

Historical audit of the October 5 draft. The updated draft now preserves the newer October 7 main-branch authentication and ZIP-security work and adds FHA EAD policy. See [weekly-policy-update-2026-10-12.md](weekly-policy-update-2026-10-12.md) for current scope and verification. The earlier test totals, lint debt, and ZIP-expansion-limit blocker below describe the October 5 snapshot, not the updated branch.

Repository: `oramusa/Zonu`; audited main commit `ea2df287c62be62bd847b70fb51d5bdc9b59f9e6`.

## Executive summary

The application has established legacy PDF/AI extraction and deterministic UAD 3.6 XML mapping paths. It previously had no UCDP transition-context evaluator or dedicated compliance result. This change adds advisory policy review alongside, without changing, proprietary scores, recommendations, Fair Housing weights, billing, sharing, account permissions, or existing production data.

New analysis results retain context and provenance within the existing `result_json`. No database migration, backfill, production connection, chargeable API invocation, or deployment was performed. This is decision support, not a UCDP submission service or full eligibility certification. Missing context is explicitly undetermined.

## Official sources checked

- [Joint GSE temporary policy exception announcement, September 30, 2026](https://singlefamily.fanniemae.com/media/document/pdf/uad-36-contingency-announcement): verified the transition dates, separate GSE requests, direct Seller scope, and sentinel-score/relief consequences.
- [Fannie Mae LL-2026-08](https://singlefamily.fanniemae.com/news-events/lender-letter-ll-2026-08-UAD-temporary-policy-exception).
- [Freddie Mac UCDP FAQ](https://sf.freddiemac.com/faqs/ucdp-faq): verified same-identifier format continuity, ZIP components, Images folder casing, supported image types, and size limit.
- [Fannie Mae Appraiser Update](https://singlefamily.fanniemae.com/originating-underwriting/appraisers/appraiser-update): residential HBU, separate present-use analysis, four tests, and subordinate nonresidential use. Investor-specific mixed-use eligibility is more restrictive than a general one-to-four-unit description; this change does not certify eligibility.
- [HUD Drafting Table](https://www.hud.gov/hud-partners/single-family-policy-drafts) and [FHA INFO](https://www.hud.gov/hud-partners/single-family-fha-info): FHA INFO 2026-22 still describes the MPR changes as proposed, with feedback through November 6, 2026; existing policy remains in effect.
- In-repository mapping evidence: six Appendix D-1 sample XMLs and their provenance README. `cross_reference_guide.csv` exists in GitHub, but its contents could not be retrieved through this session's connector; no new paths were inferred from its filename.

## Inspection findings before implementation

| Requirement | Existing implementation | Gap / risk | Implemented change or blocker | Module |
|---|---|---|---|---|
| Legacy 1004 PDF/UAD 2.6 | PDF signature validation, AI extraction, queued deterministic scoring | PDF alone does not establish UAD standard; high | Preserve PDF path; user-supplied context is explicitly unverified | `routes/analyze.js`, `aiAnalysis.js`, `queue.js` |
| UAD 3.6 upload | Authenticated ZIP endpoint and bulk sub-ZIPs | No policy context; high | Optional single-upload context; bulk remains undetermined | `routes/uad.js`, `routes/bulk.js` |
| XML, PDF, image extraction | Recursively identifies XML/PDF/JPG/PNG; first XML selected | Ambiguous XML and unguarded entry paths; high | Reject ambiguous XML and unsafe paths; discover documented image types; persist package findings | `uadIngestion.js`, `zipExtract.js` |
| XML parsing and mapping | `fast-xml-parser`, six sample-based regression fixtures | Not full schema validation; high | Validate XML syntax; reject document/entity declarations and unsupported structures; retain schema-not-validated warning | `uadMapping.js` |
| Format/version detection | Explicit ZIP route; no metadata | Could confuse MISMO version with certified UAD conformity; high | Record model identifier and supported structure, with `schemaValidated: false` | `uadMapping.js` |
| UCDP submission date | Only appraisal effective date mapped | Mandate context absent; high | Explicit current/initial submission dates, strict calendar-date validation | `submissionPolicy.js`, `PolicyReview.jsx` |
| New vs resubmission | No revision policy/history linking | No identifier/format continuity checks; high | Require original format, date, matching current/original identifiers; context is user-supplied, not UCDP-verified | `submissionPolicy.js` |
| GSE/investor/program/FHA | Proprietary scoring with GSE-related explanatory references | No complete investor/program eligibility engine; high | Separate GSE exception statuses; retain investor/program labels; no invented program checks | `submissionPolicy.js` |
| Highest and best use | Commentary captured, indicators unused | No consistency/residential review; high | Map verified four-test/summary fields; flag contradictions, primary nonresidential use, missing support; never fail solely for present-use difference | `uadMapping.js`, `policyReview.js` |
| Condition/quality | Interior/exterior and multi-unit rating mappings | No comprehensive official enum/schema validator; medium | Preserve scoring; proposed FHA rating thresholds inactive | Existing mapping/scoring; planning profile |
| GSE vs proprietary findings | Shared score/flags pipeline | No separate compliance result; high | `complianceReview` separate from `_scoreDetail`, UI and PDF | Processing paths, `PolicyReview.jsx`, `ReportPrint.jsx` |
| Fair Housing | Deterministic tiered term/pattern/proximity scanner | Evidence locations incomplete; inaccurate score disclaimer; medium | Source paths/offsets, neutral review status, visible source location, accurate disclosure; preserve all weights | `scoring.js`, mapping, results/print UI |
| AI governance | AI extracts; rules score; decision-support disclaimer exists | Prompt/model/config/history incompletely recorded; medium | Model/response ID, prompt hash, scoring-source hash, processing date, rule version, human-review notice | `aiAnalysis.js`, `policyReview.js` |
| Tests | 205 existing backend tests | New policy boundaries untested; high | 35 backend tests and 2 frontend rendering tests; existing tests retained | New test modules |

## Implemented confirmed requirements

`submissionPolicy.js` is a pure, versioned advisory evaluator. It accepts only allowlisted context, keeps Fannie Mae and Freddie Mac exception status separate, and checks mandate, reduced-functionality, pipeline-revision, and retirement boundaries. Missing GSE, format, date, submission type, or revision evidence is undetermined. It does not use appraisal effective dates as submission dates or infer exceptions from appraiser/AMC status. Same-ID format mixing is not permitted in either direction.

For reduced-functionality results, the expected GSE sentinel score and value-relief consequence are separate metadata, never substituted for AppraisalIQ scoring. These are expected policy consequences, not retrieved CU/LCA scores. A permitted result means only that the supplied context satisfies these transition checks.

Optional context is sent through existing single-upload PDF and ZIP endpoints. PDF jobs carry it through Redis to the saved result. Multi-ZIP selections from Single Upload share entered context; the UI warns to upload separately when contexts differ. Batch Mode and outer bulk ZIPs do not inherit it because per-report context is not implemented there. Their new results still record undetermined policy status and provenance.

HBU mapping uses actual sample containers: subject `SITE/HIGHEST_AND_BEST_USE` and `PROPERTY_USE_SUMMARY`, plus HBU-category valuation commentary. A present-use/HBU mismatch with support is not a failure. Standalone residential HBU, subordinate-use determination, and precise present-use type are not guessed: missing mapping evidence remains a human-review finding. No numerical mixed-use eligibility rule or FHA/GSE scoring change is introduced.

Package findings disclose missing/ambiguous PDF, image placement/content, over-60-MB delivery review, and unavailable subschema validation. Existing 100-MB local upload acceptance remains unchanged; local analysis acceptance is not UCDP delivery acceptance. Archive path checks validate every destination before writing, handle backslash/drive/absolute paths, reject duplicate file destinations, and propagate stream errors.

Fair Housing flags retain exact normalized text excerpts, source labels/paths, offsets into the normalized source, detection method, tier, and existing confidence notes. PDF quotations are AI-extracted and require original-document verification; physical PDF page/bounding-box coordinates are not fabricated. Economic-proxy matches remain lower-weight review issues; no accusation or new score threshold is introduced.

## Disabled proposed requirements

`backend/policy/fha-mpr-proposed.json` is planning metadata only, with every topic labeled Proposed, Disabled, and Pending final FHA policy. It includes C4/Q5, HBU, observation-based utilities/mechanical systems, wells/sewers, lead paint, manufactured housing, appliances, attics, and crawl spaces. It is not imported by runtime scoring or compliance evaluation. No environment flag can activate it accidentally. A future enforceable FHA profile requires final authoritative policy, effective date, verified mappings, and program-specific tests.

## Exact files changed

| File | Change |
|---|---|
| `backend/src/submissionPolicy.js` | New strict context normalization and transition evaluator |
| `backend/src/policyReview.js` | New separate HBU review, compliance result, provenance |
| `backend/src/uadMapping.js` | Syntax/format checks, verified HBU mapping, narrative source paths |
| `backend/src/uadIngestion.js` | Unambiguous XML selection, package findings, image types |
| `backend/src/zipExtract.js` | Path/duplicate-entry safeguards and stream-error handling |
| `backend/src/aiAnalysis.js` | Model/response and prompt/configuration provenance |
| `backend/src/scoring.js` | Evidence metadata and neutral status only; no weights/threshold changes |
| `backend/src/routes/analyze.js` | Validate optional policy context before credit consumption; pass to queue |
| `backend/src/routes/uad.js` | Validate optional context; attach policy review before saving |
| `backend/src/routes/bulk.js` | Attach undetermined context/provenance to bulk UAD results |
| `backend/src/queue.js` | Carry PDF context and attach review before saving |
| `backend/src/bulkPoller.js` | Attach review/provenance to batch-PDF results |
| `backend/policy/fha-mpr-proposed.json` | Disabled proposed-policy planning profile |
| `backend/test/submissionPolicy.test.js` | 17 transition/context tests |
| `backend/test/policyReview.test.js` | 11 HBU, evidence, scoring-separation and provenance tests |
| `backend/test/policyIngestion.test.js` | 7 XML, packaging and archive tests |
| `frontend/src/PolicyReview.jsx` | Optional context form and separate results/print panel |
| `frontend/src/App.jsx` | Single-upload context and result panel; correct Fair Housing disclosure and show source |
| `frontend/src/ReportPrint.jsx` | Print policy/provenance and Fair Housing source evidence |
| `frontend/test/policyReview.test.js` | 2 rendering/regression tests |
| `frontend/package.json` | Add built-in Node test script |
| `docs/policy-audit.md` | This audit, blockers and policy matrix |

## Configuration and database

- No database schema changes or existing-row updates. New fields use existing per-analysis `result_json`.
- `policyContext` is optional multipart JSON for `/api/analyze` and `/api/uad`.
- No pricing, permissions, risk-weight, threshold, or production environment changes.
- Policy enforcement is always advisory; it does not reject local analysis or drive loan approval/rejection.
- FHA draft profile has no runtime activation switch.
- Results record rule version, scoring-source SHA-256, extraction method, model/response when applicable, processing time, and configuration limitations.

## Test results

Executed with Node's existing test runner and an explicit local dummy JWT secret; no credentials or production services were used:

```sh
cd backend
JWT_SECRET=local-policy-audit-test-secret npm test
# 240 passed, 0 failed, 0 skipped; includes all 205 existing tests.

cd ../frontend
npm test
# 2 passed, 0 failed.
npm run build
# Passed (Vite production build).
npx eslint src/PolicyReview.jsx test/policyReview.test.js
# Passed.
npm run lint
# Existing full-project lint debt: 74 diagnostics (45 errors, 29 warnings).
```

Original-vs-modified checks confirm identical diagnostic counts for App.jsx (28 errors, 21 warnings) and ReportPrint.jsx (1 error, 1 warning); the other files producing diagnostics are unchanged. No test or lint rule was weakened/deleted. Initial test setup required installing the existing locked dependencies, building bcrypt locally, restoring the exact repository binary ZIP fixture, and supplying the dummy JWT secret. Missing native bindings/secrets were environment setup issues, not passing results.

The suite covers all requested transition scenarios, both format-mixing directions, unknown/missing context, strict dates, HBU mismatch/primary nonresidential/missing support, proposed FHA non-enforcement, six sample score/regression paths, legacy PDF parsing/scoring, authentication/billing, exports and report routes. There are no dedicated live sharing/account workflow tests in this checkout; existing tests do not constitute a production end-to-end verification. Frontend tests render the form/panel and print evidence; they do not replace authenticated browser/DB/Redis checks.

## Remaining blockers and recommendations only

1. **Full official XML validation:** Appendix A-1 URAR Delivery Specification, Appendix B-1 Implementation Guide, Appendix F-1 URAR Reference Guide (including HBU Chapter 16), Appendix H-1 compliance rules, current UAD 3.6 subschema/XSD, and GSE-specific messaging guides are not present in the repository tree. Add versioned authoritative copies before expanding enums, XPath mappings, formal compliance failures, or eligibility rules. Current syntax/structure checks are not subschema validation.
2. **HBU and investor/program completeness:** standalone present-use/residential-HBU paths, complete subordinate-use evidence, unit/ADU eligibility, Fannie mixed-use-specific criteria, Freddie-specific policy, and FHA current requirements need authoritative documentation and source mappings. Current review highlights uncertainty rather than declaring universal one-to-four-unit eligibility.
3. **Authenticated submission history:** matching IDs and Seller exceptions are user-supplied context. No UCDP/SSR lookup or investor exception verification exists. Historical records are not automatically backfilled. Bulk per-report context requires a manifest design.
4. **Durable analysis/review history:** current `saveResult` updates an analysis row. Added hashes allow per-result provenance but do not create an append-only revision log, reviewer corrections, or a verified original batch-request manifest. Batch prompt/config metadata explicitly says retrieval-time configuration; it must not be represented as verified original request configuration.
5. **Fair Housing evidence quality:** exact excerpts refer to normalized text; AI extraction may omit or alter PDF language. Direct PDF page/span evidence and reviewer correction workflows remain to be built. Economic-proxy boilerplate is still flagged by existing scoring; any change to its weight or suppression requires separate review/approval.
6. **Operational verification:** authenticated upload, persistent context, polling, sharing, account flows, and actual PDF rendering need local integration services and an authorized staging environment. No live customer documents or chargeable AI requests were used. Repository has no checked-in Actions/deployment process; do not infer a production deployment from a build.
7. **Existing debt outside safe policy scope:** global lint diagnostics, dependency deprecation/security warnings, ZIP expanded-size/file-count limits, complete schema/enum validation, and mutable scoring-input normalization deserve separate work. The existing scorer mutates rating fields during normalization, so repeated scoring can change field coverage counts; this audit preserves that behavior and verifies policy attachment against equivalent raw inputs rather than introducing a scoring rewrite.

## Items requiring business/legal approval

- Any Fair Housing/risk score-weight or threshold change; none made here.
- Definition and retention of append-only customer audit/reviewer history and any production database/security migration.
- Any lender-facing certification of GSE/FHA compliance, verified Seller exception, or lending decision automation; current result is advisory.
- Final FHA rule activation only after authoritative final policy and effective dates are available.

## Deployment status and next three actions

Code and tests are prepared for a draft review branch/PR. Main is not merged and no production deployment is authorized or performed. No database migration is required for these additions.

1. Add the missing official/versioned specifications and validate HBU/property-eligibility mappings and subschema behavior against them.
2. Verify both upload paths and PDF export in staging with synthetic reports and independently confirmed investor/Seller contexts; include per-report bulk context and review-history design.
3. Review/merge the draft only after those limitations are understood, then deploy through an explicit working deployment process and verify production.

## Compact transition policy matrix

“Permitted” below means transition-format eligibility only, subject to investor requirements and supplied evidence. “Both” means evaluated separately for Fannie Mae and Freddie Mac, not a shared exception. The evaluator checks the GSE/date/type/format before asserting a result.

| Format | Submission | Current UCDP date | Direct Seller exception | Transition result | Warning/consequence | GSE |
|---|---|---|---|---|---|---|
| 2.6 | New | Before Nov 2, 2026 | Any | Permitted | Investor requirements still apply | Both |
| 2.6 | New | Nov 2, 2026–Feb 28, 2027 | None | Not permitted | 3.6 required | Each |
| 2.6 | New | Nov 2, 2026–Feb 28, 2027 | Approved for applicable GSE | Permitted | Temporary exception | Each |
| 2.6 | New/post-mandate original revision | Nov 2, 2026–May 19, 2027 | Unknown | Undetermined | Confirm direct Seller exception and investor workflow | Each |
| 2.6 | Qualifying revision of pre-Nov 2 original | Nov 2, 2026–Jun 27, 2027 | Not required for this pre-mandate pipeline | Permitted | Same ID/format, verified initial date required | Each |
| 2.6 | New/qualifying resubmission | Mar 1–May 19, 2027 | Applicable approval, or qualifying pre-mandate revision | Permitted | Expected CU 999; no applicable value R&W relief | Fannie Mae |
| 2.6 | New/qualifying resubmission | Mar 1–May 19, 2027 | Applicable approval, or qualifying pre-mandate revision | Permitted | Expected LCA 99; no applicable value R&W relief | Freddie Mac |
| 2.6 | New | May 20–Jun 27, 2027 | Any | Not permitted | UCDP unsuccessful/fatal for new legacy submissions | Both |
| 2.6 | Resubmission of eligible pre-May 20 original | May 20–Jun 27, 2027 | Approval needed if original was post-mandate | Permitted with proof | Initial date, original format, matching IDs required | Each |
| 2.6 | Any | Jun 28, 2027 onward | Any | Not permitted | UAD 2.6 retired in UCDP; local legacy review remains available | Both |
| 3.6 | New/qualifying same-format resubmission | Transition periods above | Not needed for format | Permitted | Full schema/program/property compliance not certified | Both |
| 2.6 ↔ 3.6 | Same Document File Identifier | Any | Any | Not permitted | No mixed standards under same ID | Both |
| Unknown/PDF alone | Any | Missing/unconfirmed | Any | Undetermined | Do not infer report standard or submission history from PDF/effective date | Unknown/each |

## Selected legacy Fannie Mae comparable review (2027-01-01)

Official references checked January 1, 2027:

- [B4-1.3-09, Adjustments to Comparable Sales](https://selling-guide.fanniemae.com/sel/b4-1.3-09/adjustments-comparable-sales), June 4, 2025 guide revision. No fixed net/gross adjustment percentage cap; market support is required. The indicated Sales Comparison Approach value must fall within the adjusted price range reported.
- [B4-1.3-08, Comparable Sales](https://selling-guide.fanniemae.com/sel/b4-1.3-08/comparable-sales), June 4, 2025 guide revision. Generally three closed comparables, with specific exceptions; listings are possible supporting data. Older closed sales may be appropriate with explanation.

The versioned advisory review is distinct from the existing UCDP format
decision, internal risk thresholds, and extraction consistency. It is
limited to the current legacy local PDF path with a user-selected Fannie
Mae/UAD 2.6 context and submission date at or after the reference revision.
This date gate does not prove historical or investor-specific applicability.
FHA, Freddie Mac and UAD 3.6 are not evaluated under this legacy rule.

The range check requires a single identified first-page record, a complete
contiguous comparable series, independently bounded indicated value and
positive adjusted prices, with exact cents arithmetic and consistent
comparable source page identity. It abstains on missing or ambiguous
evidence, unread pages or unresolved extraction issues other than the
known coordinate-grid coverage notice. The final reconciled appraisal
value is never substituted. An observed in-range result is not a
compliance determination; closed-sale eligibility and narrative market
support remain unverified. A verified out-of-range observation is a
review request, not loan rejection. The reported closed-sale count now uses [UAD 2.6 Appendix D, version 1.5, pp. 38–39](https://singlefamily.fanniemae.com/media/21731/display#page=38). Only complete settled-status syntax with independently bounded same-page source fields counts; active, contract, expired and withdrawn entries are not closed. Unrecognized or incomplete status is unverified, not a listing. The result counts reported entries, not verified distinct eligible transactions; construction-to-permanent exclusions, project rules, transaction chronology and narrative support still require human review. A below-minimum observation is not a violation or rejection. The 12-month preference is assessed at month precision only when the unique certification provides a physically sourced effective date and its complete subject address agrees with the first-page property address, city, state and ZIP. The report submission date does not substitute for the effective date. The exact 12-month boundary, same-month settlement and future or ambiguous years are not classified; only an observed older-sale date prompts a request to review rationale. Narrative sufficiency is never inferred.


The proximity reporting check under B4-1.3-08 distinguishes an explicitly
reported positive distance in miles with a compass direction from a
positive distance with no direction. Unreadable, incomplete, zero,
other-unit and unsupported descriptions remain unverified. It does not
calculate straight-line distance, impose a maximum mileage, infer market
area or assess location adjustments. The source field, comparable number,
page and physical bounds accompany the advisory result.


[B4-1.3-07, Sales Comparison Approach Section](https://selling-guide.fanniemae.com/sel/b4-1.3-07/sales-comparison-approach-section-appraisal-report),
June 4, 2025 revision, requires identified data and verification sources.
For recognized reported settled entries only, the source check distinguishes
two populated fields, explicit bounded blanks, placeholders and a generic
public-records data source from missing or ambiguous extraction. It does
not claim source reliability, specificity beyond the narrow placeholder
checks, independence, or sufficiency. Non-closed listings are not counted
as closed-sale source checks.
