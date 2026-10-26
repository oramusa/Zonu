# CompCheck — Coding Agent Context

**Role:** Coding Agent for CompCheck. This file is auto-loaded by Claude Code — keep it current as the codebase evolves.

## MVP safety integration (2026-10-26)

This branch starts from main d5a689d and integrates the necessary PDF changes
from PR #3 c1d665a with main's policy/provenance. Incoming report shares require
server-recorded verified email ownership; legacy accounts are NOT grandfathered.
Apply `backend/db/migrations/20261026_email_verification.sql` before releasing
this backend. Delivery uses the existing Resend configuration; no live migration
or email was performed during implementation.

Self-service plan/Team selection grants no upload capacity. All intake paths
check server-held entitlements; self-service bulk capacity is reserved atomically.
Existing invoiced provisioning, included grants, credit constants and pricing
remain unchanged. Invalid/missing/contradictory PDF evidence completes as
`quality_score: null`, `recommendation: review`, assessment `insufficient-data`;
it is neither low-risk approval nor automatic high-risk rejection. The older
"reject inconsistent extraction" notes below describe the imported PR's earlier
error behaviour; use the unscored outcome documented here for this integration.

Reproduction, rollout prerequisites, test commands and limitations:
`docs/mvp-safety-integration-2026-10-26.md`. No merge/deploy authorized here.

## PDF consistency guard (2026-10-07)

Latest independent-source fix: PDF subject sale price, printed price/sq ft,
Heating/Cooling, Garage/Carport and Other are copied from the subject grid and
used for comparisons without replacing appraised value or Improvements fields.
Missing PDF references are not inferred. An explicit cooling contradiction adds
a display-only source-review note with both values and no extra scoring points.
Subject price/rate consistency is checked when present; both may be absent on
non-purchase forms. Legacy/XML fallbacks and score weights remain unchanged.
Source review of a second PDF exposed these issues; fresh real-source retest of
the new fields remains pending. Do not call the prior score independently verified.
269 backend tests, frontend lint/build and React-rendered comparison checks pass.

Latest follow-up: description and adjacent dollar-adjustment columns are now
explicitly separated in the PDF prompt. Bare numeric Rooms Below Grade output
fails before scoring (including genuine scalar descriptions needing review),
without silent deletion or inferred repair. Blank descriptions remain blank.
Print legend is in the repeating table header to avoid an orphan final page.
263 backend tests and lint/build pass; latest real-source retest is pending.

2026-10-21 source-review follow-up: one scanned source PDF was manually checked
against live output/export; this is not a varied-set certification. Subject
View/Design/prior-history source now have independent extraction fields rather
than hardcoded display blanks. Bathroom full.half codes produce count-based
contextual notes, never decimal percentages; this can change scores on both PDF
and XML paths. Printed cells wrap and rate units/headline/legend are corrected.
260 backend tests, lint/build, synthetic Chromium presentation/PDF and auth checks
pass. Fresh real extraction with these latest prompt changes is still pending.
Do not commit customer PDFs, extracted JSON or screenshots. See the final section
of docs/pdf-extraction-consistency.md for verification and limits.

Real source review found PDF Site/GLA confusion. PDF extraction now requires
sale price / GLA to agree with the independently copied printed price per sq ft;
inconsistent or missing critical values fail before scoring, without silent repair
or automatic paid retries. Worker, batch poller, recovery and validation harness
share pdfAnalysisResult.js. Displayed PDF flags use the existing scoring engine
plus a display-only listing-status check. Weights and UAD ingestion are unchanged.
This is arithmetic consistency, NOT independent source verification: mutually
consistent model errors can pass. 256 backend tests pass. Subject energy grid reference takes precedence for
comparison; screen/print Fair Housing disclosures now match existing penalty behavior. Field-type scoring no longer concatenates date/packed-code
digits into quantities; subject grid references replace unrelated baselines. Unused blank comparable columns (including printed zero totals)
are omitted conservatively; partially populated properties still fail verification. Live user-PDF
re-extraction is unverified because no Anthropic credentials are available here.
Old saved results are untouched and require a new upload. Details:
docs/pdf-extraction-consistency.md.

## Authentication security update (2026-10-07)

Browser auth now uses an HttpOnly cookie and same-origin `/api` requests,
including the static landing page. Login/signup no longer expose JWTs in JSON.
The app removes the old localStorage credential and restores auth via `/auth/me`.
Password reset uses Resend (`RESEND_API_KEY`, `AUTH_EMAIL_FROM`); raw links are
never logged or returned by the API. New links use a URL fragment. Resetting a
password atomically consumes links and increments `users.auth_version`, rejecting
all old sessions. Apply `backend/db/migrations/20261007_auth_version.sql` before
deploying this backend, and deploy the cookie-aware frontend alongside it.

Verified: 234 backend tests, clean frontend lint/build, synthetic Chromium auth
smoke and print/PDF rendering. ZIP containment/expansion limits, CSV formula
protection, bounded successful signups and recipient-only legacy sharing are
covered by regression tests. Dependency audits report zero known vulnerabilities.
Use Node >=22.12 (Node 24 recommended); bcrypt/Multer/Puppeteer are updated. No live migration, sender setup,
real email delivery or production deployment was performed. Deployment steps
and compatibility details: `docs/auth-security.md`.

---

## 🚨 LAUNCH-BLOCKING — NOT DONE (tracked 2026-07-15)

**Field-mapping validation against a real, varied sample set of 1004 PDF
forms** — catch edge cases in the AI/PDF-extraction path
(`aiAnalysis.js`) before a paying customer hits them.

**Status: NOT done.** Do not confuse this with the extensive UAD 3.6
testing completed this session (see "MH2/2-4-unit property-type testing"
sections below) — that validated the deterministic XML path
(`uadMapping.js`) across 12 real Fannie Mae samples. **This is a
separate, still-open item for the PDF path specifically.**

Why this matters and is genuinely different from the UAD 3.6 testing
already done:
- The AI/PDF path is probabilistic (Claude reading a scanned/generated
  PDF), fundamentally different failure modes than UAD 3.6's deterministic
  XML parsing (e.g. misreading a field, unusual PDF layouts, scan
  quality issues) — UAD 3.6 testing does not surface these
- Most real-world submissions today are still PDFs (UAD 3.6 adoption is
  still ramping toward the Nov 2, 2026 mandate) — the PDF path is likely
  still the primary real-world usage path at launch
- Currently blocked from testing this at all: Anthropic API credits are
  exhausted (see billing note elsewhere in this doc) — need credits
  restored at console.anthropic.com before this can be run

**Next step when unblocked:** run a varied set of real 1004 PDFs (not
just the synthetic fixtures used for other testing) through `/api/analyze`,
check extraction accuracy across different scan qualities/layouts/
property types, same rigor as the UAD 3.6 property-type testing.

---

## ✅ RESOLVED — Frontend/Backend Scoring Duplication (2026-07-15)

**This was launch-blocking and is now fixed.** The long-flagged
duplication between `scoring.js` (backend) and `App.jsx` (frontend) was
worse than "code smell" — it caused a genuine correctness bug where the
**frontend headline could show "approve" while the backend's real, saved
recommendation was "review."**

**Root cause:** the frontend had its own independent copy of
`buildSubjectValues`/`computeCompScore`/`diffLevel`/`FIELD_GROUPS`, which
had diverged significantly from the backend's real logic:
- Missing the 4 interior/exterior condition/quality fields entirely
- Flat 10% threshold instead of backend's real per-field/ordinal/
  categorical thresholds
- Unweighted red/yellow proportion formula instead of backend's weighted-
  points system
- **Zero Fair Housing integration in the frontend's local score** — so a
  report with genuine coded language, floored to "review" by the backend,
  could still show "approve" in the frontend's own headline computation

**The real absurdity:** the backend's correct, fully-computed
`_scoreDetail` (weighted scores, real flags, FH penalty applied) was
*already* being sent to and received by the frontend inside `result_json`
— the frontend was just **overwriting it with its own wrong recomputation**
immediately after fetching, at 4 call sites (3 in `App.jsx`, 1 in
`ReportPrint.jsx`).

**Fix — Option (a): frontend now consumes backend's real data instead of
recomputing.** Not new infrastructure — deleted the overwrite, wired
existing correct data through:
- Backend: `computeScore()` now also returns `subjectValues` (additive,
  non-breaking) so frontend doesn't need its own `buildSubjectValues()`
  copy for display
- Frontend: all 4 overwrite sites now prefer backend's real value,
  falling back to local recompute only if genuinely absent.
  `plainLanguageSummary()` reads backend's real `.recommendation`.
  `CompareTable` reads backend's real `compScores`/`flags` for header
  score and per-cell coloring. `FIELD_GROUPS` now matches backend's
  canonical field list exactly (including the interior/exterior split),
  so Compare Homes can finally display fields it structurally couldn't
  show correctly before.

**Verified heavily, not just implemented:**
- Real UAD sample end-to-end: Risk Score 27, "Looks Good," Flags (18)
  with real 5-high/13-medium breakdown, real weighted per-comp scores
- **Reproduced the exact original bug on purpose to confirm the fix**: a
  synthetic result via the real `computeScore()` (simulating `queue.js`'s
  actual pipeline), engineered with a clean comp set but genuine coded
  Fair Housing language flooring the score to 40/review — confirmed live
  the headline now correctly shows review-band text, not "looks solid"
- Compare Homes confirmed showing real Interior/Exterior Quality/
  Condition rows with correct values
- Full backend suite 148/148, frontend production build clean

**Not yet verified:** the real PDF/AI ingestion path end-to-end — still
blocked on Anthropic credit exhaustion. The fix is ingestion-path-agnostic
(`queue.js` attaches `_scoreDetail` identically to `routes/uad.js`), but
needs a real run once credits are restored — don't assume it works on the
PDF path just because it's confirmed on UAD, given how many "should work
the same" assumptions this session has found to be wrong in practice.

---

## Stack Context

- Frontend: React/Vite
- Backend: Node/Express
- Queue: BullMQ/Redis
- DB: PostgreSQL 16
- AI: Anthropic API (incl. Batch API for bulk processing)
- Core function: analyzes Fannie Mae Form 1004 PDFs (and soon UAD 3.6 XML/ZIP) for risk scoring, comp quality, Fair Housing language detection

---

## Working Conventions

- No full-file rewrites when targeted edits suffice — use diffs/patches
- Corporate navy/blue styling for UI (bank/government audience)
- Kill stray Node processes via `lsof -i :3000` / `kill -9` before restarting dev servers
- PostgreSQL must use explicit `/opt/homebrew/opt/postgresql@16/bin/initdb` path (v14/v16 conflict resolved this way previously)
- All planning/architecture docs live in this repo alongside code, not just in chat

---

## Running the App Locally

- Backend: `cd backend && npm run dev` (needs Postgres + Redis running).
  Worker: `npm run worker`. Bulk poller: `npm run bulk-poller`.
- Frontend: `cd frontend && npm run dev` (Vite, default port 5173).
- Backend tests: `cd backend && npm test` (Node's built-in test runner,
  zero extra dependencies — add new tests the same way).

---

## Handling Real Appraisal PDFs

Never render real appraisal PDF content (via the Read tool or by pasting)
directly into a chat transcript — appraisals contain PII (borrower names,
addresses, income). For any accuracy validation against real PDFs, use
direct API-call scripts (see `backend/validation/`) that write results to
gitignored output folders, not chat.

---

## Actual File Structure (verified 2026-07-07)

Backend files live in `backend/src/`. Confirmed real files:

- **`scoring.js`** — the risk scoring engine. Already at **v3**. Weighted,
  field-specific thresholds (sourced to Fannie Mae CU/USPAP), Fair Housing
  penalty integrated directly into score, full audit-trail explanation
  builder, tiered Fair Housing weighting (direct coded language vs.
  lower-confidence economic-proxy language), `noUsableData` guard that
  forces failed extractions to the highest-risk band instead of defaulting
  low. Mature, documented, functioning.
  - **Added 2026-07-08:** `checkAdjustmentArithmetic(comp)` — verifies
    `salePrice + netAdjustment ≈ adjustedValue` (within $5 tolerance) per
    comp. Catches sign-drop/flip errors on `netAdjustment` that the existing
    magnitude-based flagging (`parsePct`, `parseDollar` — both sign-agnostic
    by design) is structurally blind to. Always fires `severity: 'red'`,
    weighted at `FIELD_WEIGHTS.adjustmentArithmeticMismatch` (major: 20,
    same ceiling as `salePrice`/`feeSimple`). Labeled `"Verify: Adjustment
    Arithmetic"` with `category: 'verify'` — distinct from confirmed-violation
    flags (Fair Housing, Fannie Mae thresholds) since legitimate supplemental
    adjustments could cause false positives and there's no production data
    yet on real-world false-positive rate. New `parseDollarSigned(s)` helper
    added alongside (preserves sign, handles `-6900`, `-$6,900`, accounting
    format `($6,900)`).
- **`aiAnalysis.js`** — Claude-based extraction only (explicitly does NOT do
  Fair Housing judgment — that's deferred to `scoring.js` by design, for
  determinism/auditability). Handles both real-time and Batch API paths,
  JSON truncation repair, narrative text extraction.

---

## Current Priorities

1. ~~Verify `biasAnalysis` usage across the codebase~~ — **DONE (2026-07-07).**
   Found and fixed via Claude Code in VS Code:
   - `backend/src/scripts/recoverOrphanedBatch.js` now calls `buildBiasAnalysis(scoreDetail)`
     before saving, matching `queue.js`/`bulkPoller.js` — previously would have
     silently surfaced `riskLevel: "none"` on any orphaned-batch recovery.
   - `frontend/src/recoverOrphanedBatch.js` — deleted (broken duplicate, dead imports).
   - `frontend/src/App.jsx` — removed unused, stale `SYSTEM_PROMPT` that instructed
     the AI to do its own Fair Housing judgment, contradicting the deterministic-
     scoring architecture. Confirmed dead code (`node --check` passes, 54 backend
     tests pass, Vite compiles cleanly).
   - Open follow-up: confirm the stale `SYSTEM_PROMPT` was never wired to an
     actual API call anywhere in the frontend, to rule out other leftover
     remnants of an earlier architecture.
2. ~~Dev environment issue~~ — **DONE (2026-07-07).** Root cause was never
   a real backend/CORS/connectivity problem — a browser extension (likely a
   password manager) was intercepting clicks on the email field, disrupting
   the sign-in request before it completed. A generic `.catch()` block then
   showed the same misleading "Is the backend running?" message regardless
   of actual cause. Fixed via Claude Code in VS Code:
   - Added shared `describeFetchError(err, response)` helper in `App.jsx`
   - Wired into all four fetch error handlers (sign in/sign up,
     forgot-password, reset-password, history favorite-toggle)
   - Now distinguishes: true network failure vs. non-2xx response with
     unparseable body vs. malformed 2xx body vs. normal backend error
     (e.g. 401 wrong password — unaffected, still shows real message)
   - Verified all four scenarios with mocked network conditions; 54 backend
     tests still pass
3. **Report generation** — **DONE (2026-07-08).** Full PDF export shipped,
   end to end.

   **What was built:**
   - Backend: `signPrintToken`/`verifyPrintToken` (auth.js), `reportExport.js`
     (shared Puppeteer browser instance, explicit timeouts), `routes/report.js`
     (token-gated print-data endpoint), `POST /history/:id/export` in
     `history.js` (ownership check + request timeout), `puppeteer` added as
     a backend dependency.
   - Frontend: `printMode` support in `CompareTable` (always-expanded,
     no fullscreen button, no scroll-clipping), new `ReportPrint.jsx`
     (linear/stacked report layout), path-based routing for
     `/report/:id/print`, and a "Download Report" button in `ResultView`'s
     headline area — wired at all three places `ResultView` is used (single
     upload, batch mode, history).

   **Corrected decisions from original plan (recon done before building):**
   - Frontend print route, NOT backend SSR — backend has zero React/JSX
     toolchain; Puppeteer navigates to a real running frontend URL via
     `config.frontendUrl` instead
   - `POST /history/:id/export` (not a `/reports` router, which doesn't exist)
   - Shared Puppeteer browser instance + explicit timeouts built in from the
     start — same category of fix as `aiAnalysis.js`'s Anthropic client
     timeout, to avoid a repeat of "untimed request silently hangs a worker"

   **Three real bugs found during verification (from running it, not just
   reading code):**
   1. Puppeteer v24's `page.pdf()` returns `Uint8Array`, not a Node `Buffer`
      — Express silently JSON-serialized it into garbage instead of binary
      PDF bytes. Fixed with explicit `Buffer.from()`.
   2. **Structural gotcha worth remembering for future routes:** every
      router's blanket `.use(requireAuth)` (no path prefix) intercepts
      *every* `/api/*` request passing through it, not just its own routes.
      `reportRouter` (intentionally unauthenticated, token-gated instead)
      was getting killed by `analyzeRouter`'s auth check before ever
      running, purely due to mount order in `server.js`. Fixed by
      reordering; left a comment in `server.js` explaining why — check this
      again if any future unauthenticated route gets added.
   3. `_scoreDetail` shape mismatch — the backend's own `_scoreDetail` uses
      different field names than `plainLanguageSummary()` expects; the live
      app silently papers over this by always recomputing client-side after
      fetch. `ReportPrint.jsx` wasn't doing that recompute — fixed by calling
      the same `computeScore()` the live app calls.

   **Process note:** during first-pass visual verification, real DB rows
   (real borrower/lender names) were briefly rendered into a chat via
   screenshots — caught immediately, stopped, all artifacts deleted. Second
   verification pass (the UI button) used a synthetic fixture ("Jane
   Fixture"/"Fixture Bank") correctly, per the PII-handling rule above.

   Verified: 8-page real PDF (~700KB, ~2-4s generation), correct headline/
   score/recommendation, Compare Homes table renders fully with correct
   coloring, no clipping, Flags/Fair Housing sections render correctly, page
   breaks work. Download button verified with synthetic data across all
   three ResultView usage sites. Backend's 76 tests still pass.

4. **Agent pipeline build-out — remaining scope, deprioritized relative to
   report generation.** Note: `scoring.js` and `aiAnalysis.js` currently
   run as part of one main analysis queue (`queue.js`), not yet as discrete
   per-stage workers. Splitting them into separate BullMQ stages is
   architectural cleanup, not a functional gap — hold off until there's a
   concrete reason (e.g. wanting to re-score without re-extracting, or
   institutional audit requirements needing independently-logged stage
   outputs). Don't build six separate workers preemptively.
   - **UAD 3.6 XML/ZIP ingestion — scaffolding DONE (2026-07-08), field
     mapping IN PROGRESS (2026-07-08) with real Fannie Mae reference data.**

     Recon confirmed the clean architecture: `computeScore()` and
     `buildBiasAnalysis()` in `scoring.js` have zero knowledge of where
     their input JSON came from — nothing in the scoring pipeline calls
     `aiAnalysis.js` or knows about PDFs. So UAD 3.6 is genuinely "a second
     front door": a new deterministic XML parser producing the same
     normalized shape (`subject`, `marketConditions`, `siteAndImprovements`,
     `salesComparison`, `narrativeTexts`, etc.) that `aiAnalysis.js`
     currently produces via AI extraction — everything downstream
     (scoring, Fair Housing scanning, saving) is unchanged. Must reuse
     `attachCombinedNarrative()` (already a standalone exported pure
     function) when populating `narrativeTexts`, or the Fair Housing
     scanner gets nothing to scan.

     **What was built (scaffolding only, no real field-mapping yet):**
     - `pdfValidation.js` — added `isValidZipBuffer()` (magic bytes
       `PK\x03\x04`), matching `isValidPdfBuffer()`'s convention
     - `uadIngestion.js` — `ingestUadZip(buffer, extractDir)`: extracts
       ZIP, recursively locates XML/PDF/image files (skips
       `__MACOSX`/dotfiles, same pattern as `bulk.js`), returns paths + raw
       XML text + warnings (missing/multiple XML or PDF). Has a clearly
       marked `TODO(UAD 3.6 field mapping)` block showing exactly what real
       parsing code goes where, and what shape it must produce.
     - `routes/uad.js` — `POST /api/uad`, own dedicated router (not folded
       into `analyze.js` or `bulk.js` — those have wrong-shaped multer
       configs and different semantics). Disk-based multer
       (`config.maxUadZipSizeMb = 100`, comfortable headroom above the 60MB
       UAD ceiling — `analyze.js`'s 15MB memory-storage config was the
       wrong template; `bulk.js`'s disk-storage pattern was the right one
       to follow). Magic-byte validation before any work. Currently returns
       a diagnostic `status: "extracted_only"` response — no `analyses` row
       created yet, nothing queued, since there's nothing to score until
       field mapping exists.
     - `config.js` — added `maxUadZipSizeMb: 100`
     - `server.js` — mounted `uadRouter`

     Verified with a synthetic ZIP (fake XML/PDF/image, zero real appraisal
     data) — correctly reports `xmlFound`/`pdfFound`/`imageCount`, rejects
     non-ZIP files, requires auth, leaves no stray temp directories. 76
     backend tests still pass.

     **Still blocked:** real XML→internal-schema field mapping needs
     Appendix D-1 (sample XML files) and Appendix G-1 (legacy-to-3.6
     cross-reference/xPath guide) downloaded from Fannie Mae's UAD page
     (see reference section below) — pick up at the `TODO` comment in
     `ingestUadZip()` once those are in hand. Don't guess XML tag names
     without them — same class of costly rework already experienced once
     with the AI extraction prompt.

     ---

     **UPDATE (2026-07-08): both reference documents obtained, real field
     mapping underway.** Real files: `SF1_Appraisal_v1.4.xml` (a genuine
     single-family sample from Appendix D-1) and the Appendix G-1
     cross-reference guide (1,626-row xPath/field mapping, converted to
     CSV) — both should live in `backend/test/fixtures/uad36/`. Every
     finding below verified against the real sample XML, not inferred.

     **Fields confirmed and mapped (CSV + real XML agree):** subject/comp
     address, GLA, condition/quality ratings, comp sale price, net
     adjustment total, adjusted sale price, proximity, adjustment line
     items, appraiser name/license, effective date.

     **Five real structural mismatches found between UAD 3.6 and our
     existing internal schema — decisions made:**

     1. **Condition/quality split into interior + exterior — DECIDED.**
        UAD 3.6 has `InteriorConditionRatingCode`/`ExteriorConditionRatingCode`
        (same split for quality) where the legacy 1004/our schema had one
        value each. Decision: store as four separate schema fields
        (`interiorQuality`, `exteriorQuality`, `interiorCondition`,
        `exteriorCondition`) rather than collapsing to one — real
        information would be lost if they ever diverge (e.g. renovated
        interior, neglected exterior). Implemented in `scoring.js`:
        `FIELD_GROUPS`/`FIELD_WEIGHTS`/`ORDINAL_FIELD_KEYS` updated, new
        `backfillPairedRatingFields()`/`backfillConditionQualityFields()`
        run once at the top of `computeScore()` so both ingestion paths
        (AI/PDF backfills both as the same value; native UAD provides both
        natively) work without either path needing to know about the
        other's schema. **Weight: halved to `minor:3, major:6` per axis**
        (not the original single field's `minor:5, major:12`) so the
        combined worst-case (both axes wrong) matches the original
        single-field worst-case rather than silently doubling condition's
        relative importance in the overall score — same "don't let more
        granularity produce unfair inflation" principle already applied to
        per-comp averaging elsewhere in `scoring.js`.
        - **New tracked tech debt, not urgent:** `App.jsx` (frontend) has
          its own separate copy of `FIELD_GROUPS`/`FIELD_TOOLTIPS`/
          `buildSubjectValues` — NOT imported from backend `scoring.js`,
          different runtime. The interior/exterior split above only
          affects the backend risk score for now; the live Compare Homes
          UI still shows the old single condition/quality fields. Worth
          fixing eventually (duplicated field definitions are exactly the
          kind of drift risk that caused the `biasAnalysis` bug earlier),
          but not blocking UAD 3.6 ingestion work.
     2. **Comp sale price has two `SALES_HISTORY` entries — real bug risk,
        being fixed with a regression test.** One is the current
        transaction, one is that comp's own prior sale years earlier
        (`xlink:label` containing `"PriorSales"`). A naive "take the first
        match" would work by document-order luck but is fragile — same
        class of latent bug as the sign/polarity issue. Decision: filter
        explicitly on absence of `"PriorSales"` in `xlink:label`, write a
        specific regression test using the real comp data (460000 current
        vs. 430000 prior).
     3. **Narrative text is unified into repeating `VALUATION_COMMENTARY`
        blocks, not five named fields.** No `<NEIGHBORHOOD_DESCRIPTION>` tag
        — real free text lives across ~8 categories (`ValuationAnalysisCategoryType`
        enum: Market, SalesContract, SubjectListing, HighestAndBestUse,
        OverallQualityAndCondition, etc. — 29 possible values total).
        **This resolves the open Fair Housing risk flagged earlier:** real,
        substantive free text (71-284 chars each in the sample) does
        survive in UAD 3.6, contrary to the earlier concern that structured
        fields might squeeze out narrative commentary. Decision: scan ALL
        `VALUATION_COMMENTARY` blocks regardless of category (same
        "scan everything" approach `otherNarrativeSections` already uses
        for the AI-extraction path) — coded language could land in any
        category depending on what the appraiser wrote, not reliably in
        one predictable field like the legacy form encouraged.
     4. **Gross adjustment total must be computed, not read** — no
        dedicated UAD 3.6 field exists for it (only net adjustment does).
        Decision: sum `abs(ComparableAdjustmentAmount)` across every
        `COMPARABLE_ADJUSTMENT` line item per comp. Genuinely different
        code from the AI-extraction path (which just returns
        `grossAdjustmentPct` directly from the model).
     5. **Appraiser/supervisory-appraiser/trainee share one generic `PARTY`
        structure**, distinguished only by nested
        `ROLE_DETAIL/PartyRoleType` (Appraiser, Lender, Client,
        ManagementCompany, `SignificantRealPropertyAppraisalAssistance` for
        trainees). Decision: filter `PARTY` list by role, don't assume
        fixed position/count.

     **Implementation order — COMPLETE (2026-07-08).** All five structural
     differences mapped and tested against real fixture data:

     - `backend/test/fixtures/uad36/` — real sample XML, converted
       cross-reference CSV, README noting provenance (public Fannie
       Mae/Freddie Mac sample data — safe to commit, not customer PII)
     - `backend/src/uadMapping.js` — the real XML→schema mapper, handling
       all 5 structural differences
     - `backend/test/uadMapping.test.js` — 17 new regression tests against
       real fixture data (93/93 total passing, was 76 before this)
     - Sale price: `findCurrentSalePrice()` explicitly filters out
       `SALES_HISTORY` entries with `"PriorSales"` in `xlink:label` —
       regression test locks in the real scenario (460000 current vs.
       430000 prior for the same comp)
     - Narrative: all `VALUATION_COMMENTARY` blocks → `otherNarrativeSections`
       regardless of category → `attachCombinedNarrative` — verified against
       all 8 real commentary blocks
     - Gross adjustment: computed as `sum(abs(ComparableAdjustmentAmount))`
       per comp, verified on all 3 real comps

     **Two more real bugs caught during verification (from running against
     real fixture data, not from code review):**
     1. `COMPARABLE` is a repeating MISMO element but was initially accessed
        as a bare object in three places — silently zeroed out proximity,
        net adjustment, adjusted value, price/sqft, and gross adjustment for
        every comp. Fixed with a `firstComparable()` helper.
     2. `fast-xml-parser` collapses any element with both text content and
        an attribute into `{'#text': ..., '@_attr': ...}` — silently broke
        GLA (which has an `AreaUnitOfMeasureType` attribute). Fixed
        centrally in a shared `text()` helper rather than patching each
        call site.

     Verified end-to-end via real HTTP test: rebuilt an actual ZIP from
     fixture files, POSTed to `/api/uad`, confirmed correct extraction +
     mapping — right subject address, appraised value, comp count,
     appraiser name, narrative section count.

     **Remaining before this is fully functional:** ~~`routes/uad.js` still
     returns a diagnostic `status: "mapped"` response~~ — **DONE
     (2026-07-08). UAD 3.6 ingestion is now fully functional end-to-end.**

     **Decision: synchronous, no BullMQ queue.** `mapUadToInternalSchema()`
     has none of the failure modes (external API calls, rate limits,
     transient errors) that justify a queue for the PDF/AI path, and it's
     fast (sub-second on the real sample) — same reasoning already applied
     to the Puppeteer PDF-export route.

     `routes/uad.js` now: validates ZIP → extracts + maps → if mapping
     fails, 400 with no row created (mirrors `analyze.js`'s
     validate-before-creating-a-row pattern) → otherwise
     `createAnalysisRow` → `markProcessing` → `computeScore` →
     `buildBiasAnalysis` → `saveResult`, run inline, same sequence as
     `queue.js` uses for the async PDF path. Returns `{ id, status: 'pending' }`
     for frontend-shape consistency even though the row is already `'done'`
     by response time. `markError` on any post-row-creation failure.

     **Verified with real HTTP round-trips (real ZIP, real server, real
     DB):** `POST /api/uad` creates a real row; the **existing**
     `GET /api/analyze/:id` poll endpoint works unchanged for UAD-originated
     rows (confirms `getAnalysis` genuinely has no format assumptions, as
     the original recon predicted) — correct subject address, appraised
     value, comp count from real XML; invalid ZIP → 400, no row; no auth →
     401; cross-user access → 403, same ownership check as PDF-originated
     rows. All 93 tests still pass, zero regressions.

     **Net result:** UAD 3.6 uploads are indistinguishable from PDF uploads
     to the frontend and to every downstream consumer (scoring, Fair
     Housing, bias analysis, history, and — once wired for display — PDF
     report export) — exactly the "second front door" architecture the
     original recon predicted, now proven correct in practice.
   - Comparable analysis — largely covered by `scoring.js`'s existing
     per-comp logic; confirm if anything further is actually needed
   - Fair Housing language — **already implemented** in `scoring.js`
   - Risk scoring — **already implemented** as `computeScore()`
   - Batch orchestrator — **partially implemented**: `aiAnalysis.js` has
     `submitBatch`, `chunkIntoBatches`, `getBatchStatus`, `getBatchResults`

---

## UAD 3.6 Ingestion — Reference Documents (added 2026-07-07)

Source page: https://singlefamily.fanniemae.com/delivering/uniform-mortgage-data-program/uniform-appraisal-dataset
(Freddie Mac mirror: https://sf.freddiemac.com/tools-learning/uniform-mortgage-data-program/uad)

Note: exact file download URLs weren't retrievable via automated fetch —
go to the page directly and look for these documents by name in the UAD 3.6
Documentation section.

Key documents to pull (use the "-1" / URAR versions, not Update/Completion Report ones):

- **Appendix A-1: URAR Delivery Specification** (xlsx) — the UAD dataset and
  XML mapping based on MISMO v3.6. This IS the spec.
- **Appendix B-1: URAR Implementation Guide** (zip) — data mapping, field
  formats, PDF display logic, comparable grid guidance.
- **Appendix D-1: URAR Sample Scenarios and XML Files** (zip) — **best
  starting point.** Real example XML files to parse against and test with,
  rather than reasoning about the spec abstractly.
- **Appendix G-1: Redesign to Legacy UAD Cross Reference Guide** (xlsx) —
  data points, enumerations, and xPaths of the redesigned UAD mapped to
  existing legacy UAD elements. This is the direct translation layer between
  what `aiAnalysis.js` currently extracts and the new UAD 3.6 XML format.
- **UAD 3.6 Subschema** (zip) — schema with additional GSE enforcement rules,
  useful for XML validation before/during parsing.

### Key technical facts confirmed (2026-07-07 web research)

- Delivery format: ZIP file (max 60 MB, up from 15 MB legacy ENV limit)
  containing XML data file + human-readable PDF + images folder (separate JPEGs)
- New report structure: 29 sections, no General Addendum, no form numbers
  (replaces 1004, 1073, 2055, etc. with one dynamic URAR)
- Nearly all narrative-addenda commentary is now structured/discrete data —
  **open risk: our Fair Housing scanner (`scanFairHousingLanguage` in
  scoring.js) relies on scanning narrative text; need to verify there's still
  adequate free text to scan once UAD 3.6 forms start coming through, or
  whether coded language could concentrate in whatever narrative fields remain**
- Mandate is based on UCDP submission date, not appraisal effective date —
  relevant only if/when we integrate directly with UCDP; not relevant to our
  ingestion-only scope
- Recommended approach: since XML is already structured/schema-conformant,
  ingestion can likely use a deterministic XML parser (no AI extraction
  needed for this path) — genuinely simpler than the current PDF path in
  aiAnalysis.js, not more complex, aside from the new ZIP-handling step

---

## ⚠️ CRITICAL — Cross-Path Scoring Parity Gap (found 2026-07-08, IN PROGRESS)

**Found by the Testing/QA Project, not by any code review or existing test.**
This was a live, active issue in production-shape code — not a future risk
or hypothetical edge case. **Update: investigating this surfaced an even
more critical, unrelated live bug — see below. That bug is now FIXED.**

### Part 1: Field-coverage parity audit — DONE (2026-07-08)

- `backend/test/uadFieldCoverage.test.js` — 6 tests, locks in current
  coverage (11/36 comp-level, 5/36 subject-level fields) against the real
  fixture. Fails loudly if either side drifts without a deliberate update
  (verified: simulated adding an untracked `FIELD_GROUPS` key, confirmed
  clear failure message).
- **Field investigation (documented in `uadMapping.js` header, not yet
  implemented):**
  - 8 fields confirmed mappable via simple lookup (real xPath + real data
    verified): `aboveGradeBedrooms`/`aboveGradeBaths`, `dateOfSale`, `site`,
    `view`, `designStyle`, `heatingCooling`, `basementFinished`,
    `feeSimple`/`leasehold`
  - 6 fields confirmed mappable but need list-filtering, not direct lookup:
    `fireplace`/`porchPatioDeck`/`otherFeatures` (filter AMENITY list),
    `timeAdjustment`/`saleOrFinancingConcessions` (filter
    COMPARABLE_ADJUSTMENT by type), `roomsBelowGrade` (count ROOM entries)
  - `roomCountTotal`, `garageCarport` — real xPath exists, not confirmed
    with data in the one sample (may be legitimately optional)
  - Genuinely harder, not clean 1:1: `dataSource`/`verificationSource`/
    `dataSourceValue`/`effectiveDateSource` (require xlink relationship-graph
    tracing), `functionalUtility`/`energyEfficientItems` (no dedicated
    field, needs synthesis), `location` (partial semantic match at best)
  - **Realistic scope: 14 of 25 blank fields (56%) are mappable with
    already-confirmed real data** — would take coverage from 11/36 (31%) to
    25/36 (69%). Remaining ~7 are either harder or unconfirmed.
  - **Not yet implemented — this is a scoped decision for a future
    session,** not done as part of this finding.

### Part 2: Cross-path equivalence tests — DONE (2026-07-08)

`crossPathEquivalence.test.js` — 8 tests: clean/matching, uniform
condition/quality mismatch, the axis-specific case UAD can express and AI
structurally cannot (asserted as strict inequality, not equality),
adjustment thresholds, Fair Housing regardless of narrative structure,
`noUsableData` from both directions, and a test quantifying the
coverage-gap bias itself (UAD-sourced score < AI-sourced score for
identical underlying mismatches — now a **tracked number**, not silent).

### Part 3: A far more serious bug found along the way — FIXED (2026-07-08)

**While writing the adjustment-threshold test, discovered: the Fannie Mae
hard-guideline checks (net adjustment >15%, gross adjustment >25%) had
NEVER actually fired, on any report, since the first commit.** Not
UAD-specific — affected the PDF path equally, the entire time.

**Root cause:** `buildSubjectValues()` correctly sets `netAdjustmentPct`/
`grossAdjustmentPct` to `'—'` for the subject (there's no such concept for
a subject property — these are comp-only, evaluated against a fixed
regulatory threshold, not against the subject). But **two independent
blank-guards** — one in `computeCompScore`'s field loop, one inside
`diffLevel()` itself — both skipped any field where the subject side was
`'—'`, before ever reaching `diffLevel`'s special-case threshold logic.
Net effect, confirmed live: **a comp with a 40% net / 60% gross adjustment
scored 0/"approve" with zero flags.**

**Why existing tests never caught it:** the sign/polarity tests called
`diffLevelCompat('-22%', 'n/a', 'netAdjustmentPct')` with a dummy `'n/a'`
subject value — not the real `'—'` placeholder `buildSubjectValues()`
actually produces in production. Tested the function correctly in
isolation, with unrealistic input that happened to avoid the bug.

**Fix:** new `COMP_ONLY_THRESHOLD_FIELDS` set carves out an exception for
exactly `netAdjustmentPct`/`grossAdjustmentPct` in both blank-guards —
every other field is still correctly gated as a genuine bilateral
comp-vs-subject comparison. Verified at every band: clean (0%, no flag) →
minor (12%/22%, yellow) → major-at-exact-boundary (15%/25%, red) → major
(40%/60%, red) → sign-agnostic (-40% still flags red correctly).

**Confirmed this fix doesn't silently change other things:** the real UAD
sample fixture's actual adjustments (6.7%/19.4%) are legitimately under
threshold — no change, good sign the fixture wasn't masking the bug. No
other test/fixture in the repo asserts a score value this touches.

**Frontend had the identical bug, independently — also FIXED.**
`App.jsx` maintains its own separate copy of `buildSubjectValues`/
`computeCompScore`/`diffLevel` for the Compare Homes UI and plain-language
summary — same hardcoded `'—'` pattern, same bug, live in what users
actually see (not just the stored backend score). Notably, the frontend's
`diffLevel` didn't even have the correct Fannie Mae thresholds before (flat
undifferentiated 10% fallback for every numeric field) — now has the exact
same `COMP_ONLY_THRESHOLDS` as the backend (10%/15% net, 20%/25% gross).
Verified live in browser with a synthetic fixture: 40%/60% comp now shows
score 100/2 red flags with correct red highlighting in the table; 5%/10%
clean comp shows 0.

**This is the second real bug caused by frontend/backend maintaining
independent copies of the same scoring logic** (first: the `biasAnalysis`
misuse fixed earlier this session). Both files now have prominent
"keep in sync" comments explaining the duplication, both prior bugs it's
caused, and recommending a future refactor (shared package, or frontend
displaying backend-computed scores instead of recomputing) — not done as
part of this fix, flagged for serious future consideration.

Full suite: 108/108 passing. Frontend compiles clean, verified in browser.

**Status: threshold bug FIXED and verified on both paths. Field-coverage
gap PARTIALLY CLOSED (2026-07-08) — 13 of 14 identified fields implemented
and verified.**

### Part 4: Field-coverage closure — 13/14 fields implemented (2026-07-08)

Coverage moved **11/36 → 23/36 comp-level, 5/36 → 11/36 subject-level.**
Every field verified against real fixture data, not just checked for
non-null.

**Implemented (13):** `aboveGradeBedrooms`/`aboveGradeBaths`, `dateOfSale`,
`site`, `view`, `designStyle`, `heatingCooling`, `basementFinished`,
`feeSimple`/`leasehold`, `fireplace`/`porchPatioDeck`/`otherFeatures`
(filtered from a repeating `AMENITY` list, nested one level deeper than
originally assumed — corrected before writing code), `timeAdjustment`/
`saleOrFinancingConcessions` (filtered from `COMPARABLE_ADJUSTMENT` by
type; `$0` correctly treated as real data, not missing).

**Deliberately excluded despite being on the original list:**
`roomsBelowGrade` — re-verification per-comp (not just on the subject)
showed every comp has one sparse `ROOM` entry with no `LevelType` at all;
implementing it would have silently returned `0` for every comp regardless
of real below-grade area (a false negative, worse than leaving blank).
Caught and excluded before shipping, contradicting the earlier
categorization rather than implementing something unreliable.

**Two more real bugs caught during this pass, before shipping:**
1. `HEATING_SYSTEM`/`COOLING_SYSTEM` parse as bare objects, not arrays, in
   this sample — an early version indexed `[0]` and silently returned
   empty. Fixed with the same defensive `arr()[0]` pattern used elsewhere.
2. The `roomsBelowGrade` exclusion above.

**Verification discipline:** ran `uadFieldCoverage.test.js` *before*
updating it, confirmed it failed with the exact expected diff, then updated
deliberately — proving the audit test actually works as a change-detector,
not just a static assertion. Added 6 new regression tests, including one
checking amenity-filtering against comp 3 specifically (not just comp 1)
to prove the list-filtering genuinely varies per comp rather than
coincidentally returning the same thing every time.

**`crossPathEquivalence.test.js` kept accurate, not just passing:** 2 of
its original 5 demonstration fields (`heatingCooling`, `fireplace`) are now
real UAD capabilities — using them would have overstated the current gap.
Updated to use fields still genuinely unmapped
(`functionalUtility`, `garageCarport`, `roomsBelowGrade`) so the test
reflects today's actual residual gap, not a stale snapshot.

**Concrete validation — the real fixture's score changed:** running
`computeScore()` on the actual UAD sample now produces **17/approve**
(up from 0/approve before this change). Same recommendation band, but now
reflects real bedroom/site/basement/porch mismatches between subject and
comps that were previously invisible — the coverage closure made the score
more honest, not just numerically different.

**New finding, tracked, not urgent:** `view`/`designStyle` are now
populated with real UAD data (useful for Compare Homes UI display) but
`scoring.js`'s `buildSubjectValues` hardcodes the *scored* subject-side
value for both to `'—'` regardless of ingestion path — the AI/PDF schema
has no `siteAndImprovements.view`/`designStyle` either. Populating these
improves display, not scoring bias. Pre-existing, unrelated to UAD work,
flagged in code comments and the coverage test.

**Still blank/TODO (unchanged from original investigation, minus
`roomsBelowGrade` moving here):** `roomCountTotal`, `garageCarport`,
`dataSource`/`verificationSource`/`dataSourceValue`/`effectiveDateSource`,
`functionalUtility`/`energyEfficientItems`, `location`, `roomsBelowGrade`.

Full suite: 114/114 passing.

### Part 5: Frontend upload UI — DONE (2026-07-09)

UAD 3.6 ZIP upload is now usable by an actual person clicking around the
app, not just reachable via direct API calls.

**Decision: single upload control with auto-detection**, not two separate
options — PDF vs. ZIP are unambiguous, non-overlapping file types (different
magic bytes/extensions), so there's no real risk of misrouting.

**What was built (`App.jsx`):**
- Extracted a shared `pollAnalysis(analysisId)` helper, used by both the
  existing PDF path (`analyzeOne` → `/analyze`) and the new UAD path
  (`analyzeUadZip` → `/uad`) — avoids a third copy of the polling-loop logic
  (100-attempt/3s-interval/timeout), same duplication risk already flagged
  twice elsewhere this session
- `isZipFile(f)` (extension + MIME check) wired into `processFile`,
  `onDrop`, and the file input's `accept` attribute
- Drop-zone copy updated: "PDF or UAD 3.6 ZIP export"
- **Bulk Upload (`/api/bulk`) deliberately left untouched** — that's a
  separate existing feature (ZIP of *many* PDFs, batch processed), not the
  same concept as a single UAD 3.6 ZIP (one appraisal). Important
  distinction to keep clear going forward.

**Verified live via Playwright-driven real Chrome:** signed up a throwaway
account, dragged in a ZIP built from the public Fannie Mae sample XML,
confirmed the full `/uad` → poll → render pipeline works — address,
borrower, lender, GLA, condition, bedrooms all populated correctly in the
actual UI. Existing PDF path confirmed via code inspection to be
untouched (falls through to the same `analyzeOne`/`/analyze` call as
before) — **worth a real browser-driven PDF upload test too**, for the same
rigor applied to the ZIP path, since this session's biggest bugs were all
caught by running things, not just reading code.

**UAD 3.6 ingestion is now feature-complete end-to-end**, from raw ZIP
upload through to a rendered, scored result in the live app.

**Revised (2026-07-09): single auto-detect zone → two explicit zones.**
Real usage immediately surfaced a problem the original single-zone
auto-detect design missed: there are three upload scenarios (PDF, UAD 3.6
ZIP, Bulk ZIP of multiple PDFs), and file-type auto-detection can tell
PDF-vs-ZIP apart but **cannot distinguish a UAD 3.6 ZIP from a Bulk ZIP** —
both are just `.zip` files. A user dragged a Bulk-style ZIP onto the
single-upload zone and got a correct-but-confusing "no XML found" rejection
instead of guidance toward the right place.

**Fix:** Single Upload tab now has two explicit, clearly-labeled zones
side by side instead of one auto-detecting zone:
- "Upload PDF" (`accept="application/pdf"` only) → `analyzeOne`/`/analyze`
- "Upload UAD 3.6 ZIP" (`accept=".zip,application/zip"` only) →
  `analyzeUadZip`/`/uad`
- A pointer under the UAD zone ("Have a ZIP of multiple PDF appraisals?
  Use Bulk Upload instead →") links directly to the pre-existing
  `BulkUploadTab` — steering a Bulk-shaped ZIP to the right place *before*
  a confusing error, not after

`isZipFile`-based auto-detection removed from `onDrop`/`processFile` —
each zone now calls its own path unconditionally, so there's no ambiguity
to resolve. Shared loading/error/history-refresh logic factored into a
`runUpload(f, analyzeFn)` helper so both zones stay in sync without
duplicating that logic (avoiding a fourth copy of this pattern).
`pollAnalysis`/`analyzeOne`/`analyzeUadZip` untouched — this was purely a
UI/UX correction, not a backend change. Verified live via real browser:
both zones render correctly, Bulk Upload pointer navigates correctly.

**Separately confirmed (2026-07-09):** both `/api/analyze` and
`/api/bulk` are currently blocked on Anthropic API credit exhaustion
(`400: "Your credit balance is too low..."`, wrapped as a misleading `500`
in `/api/bulk`) — an account billing issue, not a code problem. Needs
credits restored at console.anthropic.com → Plans & Billing before either
path can be fully used/tested again. `/api/uad` is unaffected (no AI call
involved), confirmed still fully functional.

**New feature: multi-select UAD 3.6 ZIP upload — DONE (2026-07-14).**
Users can now select/drop multiple UAD 3.6 ZIPs at once (not one outer ZIP
of ZIPs — separate files selected together), each processed independently.

**Real concurrency bug found and fixed before shipping:** `routes/uad.js`
used `'uad_' + Date.now()` (millisecond-resolution timestamp) as the sole
uniqueness key for the extraction temp directory — under real concurrent
`/api/uad` calls (which multi-select naturally produces), two requests
landing in the same millisecond would extract into the same directory,
and one request's cleanup could delete files the other was still reading
mid-parse. **Confirmed via stress test: old scheme collided 499/500 times
under a tight loop; fixed with `fs.mkdtempSync` gives 0/500.** This was a
latent risk in the original single-file implementation too, just never
triggered until concurrent usage became a real pattern.

**Implementation:** `multiple` attribute added to the UAD ZIP upload
input; single file still uses the original full-page result flow
unchanged; 2+ files route to a new capped-concurrency runner
(`runConcurrentBatch`, 4 workers in flight) calling `analyzeUadZip`
independently per file. Results render via `renderBatchResultsPanel` —
**generalized from the existing PDF Batch Mode table/detail-nav JSX**
(previously duplicated inline) so both now share one implementation
instead of a third copy — a deliberate move away from the duplication
pattern that caused two real bugs earlier this session.

Verified live: 4 synthetic UAD ZIPs dropped simultaneously → all processed
correctly and independently within seconds, correct per-row results, 0
errors, working drill-into-detail navigation, single-file flow unaffected.

**Property-type generalization testing (2026-07-14):** user tested
Condo1, Coop1, and MH1 real Fannie Mae samples (beyond the SF1 the mapper
was originally built/verified against). Two real bugs found and fixed:

**Bug 1 — Condo1: `getService` single-object assumption, same trap class
as the earlier `COMPARABLE`-array bug.** `getService(parsed)` assumed
`deal?.SERVICES?.SERVICE` is always a single object — true for SF1/Coop1/
MH1 (each has exactly one `SERVICE`), but **Condo1 has two** (an
`INSPECTION_SERVICE` and the actual `VALUATION` service), so `SERVICE`
parses as an array there. `.VALUATION` on an array is `undefined`,
cascading silently to zero comps, zero narrative, and the `insufficientData`
guard correctly-but-misleadingly firing (`score: 100/reject`, looked like
a bad appraisal rather than a mapping bug). This is exactly the "one
sample file happens to have exactly one X" trap `uadMapping.js`'s own
`ALWAYS_ARRAY` comment warns about — `SERVICE` just wasn't in that set yet.
**Fixed:** `getService` now array-safe, selects the entry with `.VALUATION`
specifically rather than assuming position/count. Condo1, Coop1, and MH1
added as real fixtures under `backend/test/fixtures/uad36/` (same
provenance/README convention as SF1), with regression tests locking in
comp count/narrative/flags for all three.

**Bug 2 — Coop1/MH1: Flags tab showing empty despite backend computing
real flags.** Backend genuinely computed correct flags (11 for Coop1, 8
for MH1) — confirmed via direct backend testing — but the live app showed
"Flags (0)" while the headline banner correctly said "7 things worth
double-checking" for the same result. **Root cause:** the headline
(`plainLanguageSummary()`) reads `result._scoreDetail.red`/`.yellow` (the
frontend's own independent score computation); the Flags tab reads
`result.flags` directly — a different field entirely.
`mapUadToInternalSchema()` sets a **stub `flags: []`** (mirroring the
AI-extraction result shape, with a comment saying "See flags array for
results" implying something downstream fills it in — nothing did). The
AI/PDF path never has this problem because Claude populates `flags`
directly as part of extraction; UAD has no AI step, so the stub `[]` was
never overwritten. `routes/uad.js` computed real flags into `_scoreDetail`
and `biasAnalysis` but never copied them to top-level `parsed.flags`.
**Fixed:** `parsed.flags = scoreDetail.flags;` added in `routes/uad.js`.

**Bug 2b — flag shape mismatch, surfaced immediately once 2 was fixed.**
Once real flags reached the tab, they rendered with blank text — `scoring.js`'s
flag shape (`{field, fieldKey, severity: 'red'/'yellow', explanation}`)
differs from the AI-extraction shape the UI was built for
(`{category, message, severity: 'high'/'medium'}`). Invisible before since
the array was always empty for UAD results. **Fixed:** added
`normalizeFlagSeverity`/`flagDisplayTitle`/`flagDisplayMessage` helpers in
`App.jsx`, used at all three flag-reading spots (sort order, "Show
details" summary badge, Flags tab body) — the summary badge previously
always showed "None" for UAD results too, same root cause. **Found the
identical bug independently duplicated in `ReportPrint.jsx`** (the PDF
export page) — fixed by importing/reusing the same three helpers rather
than re-deriving the logic a third time. **Confirmed NOT affected:** the
Fair Housing/bias tab reads `result.biasAnalysis.findings`, which
`buildBiasAnalysis()` already produces in the correct shape for both
paths — purpose-built for this consumer, no mismatch.

Verified live with real MH1 sample: Flags tab shows "Flags (8)" with real
field names, correct HIGH/MEDIUM colors, full readable Fannie Mae
explanations; "Show details" badge shows "5 high · 3 medium" correctly.

**12 real Fannie Mae UAD 3.6 samples available for testing** (5
single-family, 2 manufactured housing, 2 condo, 1 co-op, 2 multi-unit) —
worth running the remaining untested ones (Condo2, MH2, both 2-4-unit
scenarios) through the same scrutiny, given how much this round of testing
found.

### Part 6: Bulk Upload extended to accept ZIP-of-UAD-ZIPs — DONE (2026-07-14)

Bulk Upload's "Upload ZIP" card now also accepts a ZIP containing multiple
UAD 3.6 sub-ZIPs (not just its original ZIP-of-PDFs format), auto-detected
server-side after extraction (not a user-facing choice — the ambiguity is
only knowable after opening the file, unlike the earlier PDF/UAD zone
confusion which was a pre-upload UI ambiguity).

- `findZipsRecursive`/`isValidZipPath` added alongside existing PDF
  detection in `routes/bulk.js`
- Mixed PDF+sub-ZIP contents in one outer ZIP → `400`, no partial
  processing (explicit error, not silent priority-guessing)
- Sub-ZIP count capped at 100 per outer ZIP → `400` with clear message
  pointing to smaller batches if exceeded
- Sub-ZIP path runs synchronously (capped-concurrency, 4 at a time),
  reusing the same `ingestUadZip → computeScore → buildBiasAnalysis →
  saveResult` sequence as single UAD upload — no BullMQ, same reasoning as
  before (each sub-ZIP is sub-second/CPU-bound, not a slow external
  dependency like the Anthropic Batch API)
- `renderBatchResultsPanel` lifted into a standalone `BatchResultsPanel.jsx`
  component (its third consumer, after PDF Batch Mode and multi-UAD-ZIP —
  worth doing properly at this point rather than a third inline copy)
- Real fixtures added: `Condo1_Appraisal_v1.4.xml`,
  `Coop1_Appraisal_v1.4.xml`, `MH1_Appraisal_v1.4.xml`, and
  `bulk_uad_subzips.zip` (all four real samples zipped together)

**Critical bug found while testing the 100-cap: `unzipper`'s
`.Extract({path}).promise()` silently truncates extraction at exactly 16
entries for any ZIP with more than 16 files** — no error, deterministic,
confirmed via direct repro. **This was already live in production on the
single-UAD-upload path too** — real delivery ZIPs commonly have 20-40+
photos in their images folder, so this had been silently truncating real
uploads the whole time, not something newly introduced. Fixed with a new
`zipExtract.js` (reliable `unzipper.Open` + manual per-entry extraction,
verified up to 101 files), swapped into both `routes/bulk.js` and
`uadIngestion.js`. `zipExtract.test.js` added (6 tests) locking this in.

**Condo1 `getService` fix — the fix proposed earlier in this document
(Part 3) had been approved-in-spirit but never actually applied** (session
moved to a different bug before circling back, correctly not applied
without explicit go-ahead). Confirmed via direct code inspection
(`getService` still had the original single-object assumption), then
applied: `arr(deal?.SERVICES?.SERVICE).find(s => s.VALUATION) ||
services[0] || {}`. **Verified: Condo1 now maps 4 comps (was 0), 19
narrative sections (was 0), score 2/approve (was 100/reject).** Regression
tests added; the bulk-ZIP-of-ZIPs end-to-end test (which had explicitly
locked in the bug as "expected" behavior) updated to assert correct
behavior instead.

### ⚠️ Git safety scare — found and resolved (2026-07-14)

**While investigating the Condo1 fix status, discovered that this entire
multi-day UAD 3.6/report-export/bulk-upload effort had never been
committed to git** — `uadMapping.js` and everything else was sitting
modified/untracked on `main` the whole time. If the local working
directory had been lost, all of today's and recent sessions' work —
field mapping, the critical adjustment-threshold compliance fix, report
export, bulk upload extensions — could have been gone.

**Resolved:** committed everything in 6 logical commits (backend features
→ bulk/critical-fix → tests/fixtures → frontend → docs → the `getService`
fix). Verified clean working tree, 129/129 tests passing against the
committed state.

**Lesson for future sessions: verify `git status`/commits periodically
during long working sessions, not just at the very end** — don't assume
work is safely saved just because Claude Code is actively editing files.

### Bonus bug found during the git check: case-sensitivity landmine — FIXED

`frontend/src/bulkUploadTab.jsx` was tracked in git under that lowercase
filename, but `App.jsx` imports it as `"./BulkUploadTab"` (capital B/T).
**macOS's case-insensitive filesystem masked this completely all
session** — worked perfectly in local dev, but would have **broken
immediately on any case-sensitive filesystem**: Linux, Docker, and most
CI/CD and production hosting environments. This is exactly the kind of
bug that works fine until the first real deployment, then fails in a
confusing way.

**Fixed:** `git mv bulkUploadTab.jsx BulkUploadTab.jsx` (recognized as a
proper rename), committed separately with explanation. Verified: correct
on-disk filename, Vite dev server clean, `npm run build` (production
build) succeeds, live browser test clean, full suite 129/129 passing.

**Status as of 2026-07-14: all of today's UAD 3.6 work — ingestion,
multi-select, Bulk Upload's dual-path extension, the critical `unzipper`
truncation fix, the Condo1 fix, and the case-sensitivity fix — is
implemented, tested, verified live, and safely committed on `main`.**

---

## Batch Mode vs. Bulk Upload — investigated, NOT redundant (2026-07-14)

Question raised: is Batch Mode redundant given Bulk Upload exists?
**Answer, based on real code investigation, not assumption: no — keep
both.** They serve genuinely different, non-overlapping use cases:

- **Batch Mode**: purely client-side sequential loop calling the same
  `analyzeOne()`/`/analyze` real-time path as Single Upload, once per
  file. Full API price. No server-side job record — browser tab must stay
  open for the grouped progress view (though already-enqueued files do
  keep processing server-side and land in History even if the tab closes,
  just without the grouped view). PDF-only, no ZIP/UAD awareness. Real use
  case: **"I have 5 files and want results back in the next couple
  minutes while I wait."**
- **Bulk Upload**: server-side (`bulk_jobs` row created immediately,
  processed via Anthropic's Batch API, `bulkPoller.js` updates
  independently of any open tab). **Genuinely cheaper — Batch API bills at
  50% of real-time rate** (`ESTIMATED_CENTS_PER_FILE = 20` vs. full
  price), not just a UX difference. No latency guarantee — "can take up
  to about an hour, even for small batches." Handles raw PDFs, ZIP-of-PDFs,
  and (as of Part 6 above) ZIP-of-UAD-sub-ZIPs — broader content-type
  support than Batch Mode. Survives tab close/reload by design. Real use
  case: **"I have 200 files and don't need them for an hour."**

Checked for any unique Batch Mode code (endpoint, error handling, UI) —
none found; it shares `BatchResultsPanel` with everything else now. The
only thing unique to Batch Mode is the behavioral model itself (real-time
price, no server job record, must stay open) — a real tradeoff, not
leftover/dead code. **Removing it would eliminate the only "small batch,
fast turnaround" option** — Bulk Upload's Batch API path cannot return in
under a minute per file by design.

No usage data exists to know how often either path is actually used in
practice (no analytics/telemetry anywhere in the codebase; current DB
rows are almost entirely this session's own test data, not real users) —
worth revisiting this decision once real usage data exists, but the
current call is to keep both based on the genuine behavioral distinction.

---

## `schema.sql` drift — found and fully resolved (2026-07-14)

**Found while investigating the Batch Mode question:** `backend/db/schema.sql`
was missing `bulk_jobs`/`bulk_job_items` entirely — a fresh database setup
from that file alone would be missing tables Bulk Upload depends on,
breaking that feature immediately for anyone (new machine, collaborator,
disaster recovery) who tried to set up the app from scratch.

**Fixed and verified rigorously:** built a genuinely fresh Postgres
database from `schema.sql` alone, diffed `\d` output against the live dev
DB — confirmed byte-for-byte identical for the two tables.

**Expanded scope once the drift pattern was confirmed:** the same check
revealed **6 more missing tables** (`accounts`, `account_members`, `teams`,
`team_members`, `connections`, `enterprise_leads`) — Teams, Network/
Connections, and the Enterprise lead form would all have been broken on a
fresh setup too. Fixed the same way. **Caught two more real drift issues
along the way, via the same rigorous full-table diff (not limited to the
8 tables originally in scope):**
- `analyses.favorite` column was missing from `schema.sql` entirely —
  added live via an untracked `ALTER TABLE` at some point, never
  backported into the schema file
- `accounts`' column order didn't exactly match live (cosmetic, not a
  real difference, fixed for an exact match anyway)

**Final verification:** fresh database built from `schema.sql` alone
(zero errors, 33 objects created), `\d` output diffed for **all 12 live
tables** (not just the 8 touched) against that fresh build — every one
now matches exactly. Test databases cleaned up. Committed.

**`backend/db/schema.sql` is now a true, verified record of the live
schema** — a fresh `psql $DATABASE_URL -f db/schema.sql` setup will
actually produce a fully working database for every feature in the app,
for the first time. This closes a real, previously-invisible
disaster-recovery/onboarding gap.

---

## MH2 property-type testing — real findings (2026-07-14)

Continuing the pattern of "test a new property type → find something
real": user uploaded MH2 (manufactured housing scenario 2) and provided
the real human-readable PDF for reference (public Fannie Mae synthetic
sample data — safe to review, not customer PII).

**Core pipeline confirmed working correctly on MH2**: subject/comps/
appraiser/flags/scoring all populate correctly (score 27/approve, 18
flags, 4 comps, real addresses/values) — no extraction bugs found in
fields the schema already supports.

**Three genuine feature gaps identified (NOT bugs — no schema field
exists at all, so there's nothing for the mapper to have extracted into):**
1. **Manufactured Home details** — manufacturer name, HUD Data Plate/
   Certification Label, MH Advantage/CHOICEHome certification program,
   serial number, install date, skirting. Real substantial data in the
   XML, zero schema representation anywhere.
2. **Cost Approach** — depreciated cost breakdown, site value, cost
   method/type. `salesComparison` is currently the only valuation-approach
   object in the schema; no `costApproach` object exists.
3. **Site Influence** — proximity/impact ratings (e.g. "Park, Offsite,
   Beneficial"). Real structured repeating data, zero schema
   representation.

These three remain **documented, scoped-but-not-built feature gaps
awaiting a product decision** — building any of them is new schema +
mapping + scoring-integration work, not a quick fix. Worth deciding
deliberately whether Cost Approach data is even relevant to CompCheck's
risk-scoring use case (Sales Comparison Approach may be the only thing
that matters for Fair Housing/adjustment-threshold/comp-quality checks)
before building any of this.

**Category B — a real narrative-scanning compliance gap, found and FIXED
(higher priority than the three feature gaps above):**

MH2's real XML has narrative/commentary text living in **6 additional
fields outside `VALUATION_COMMENTARY`** (the only container the Fair
Housing/narrative scanner previously read): `StructureValuationCommentText`,
`SiteEstimatedValueCommentDescription`, `SalesComparisonCommentDescription`,
`ManufacturedHomeValuationCommentText`, `CostAnalysisCommentDescription`,
`ValuationReconciliationSummaryCommentDescription`. Confirmed: a real,
substantive sentence ("Subject meets requirements for CHOICEHome® and MH
Advantage...") was never reaching `narrativeTexts.allNarrativesCombined`,
meaning it was **never scanned for Fair Housing language at all**. MH2
came back `riskLevel: "none"` — likely accurate, but based on incomplete
narrative coverage, not a genuine "nothing coded here" finding the way
earlier Coop1/MH1 verification worked. **This affects the trustworthiness
of an already-shipped compliance feature, not just missing display data**
— why it jumped ahead of the three feature gaps above.

**Fixed:** narrative extraction now scans these 6 fields alongside
`VALUATION_COMMENTARY`, via a tag-name-scoped recursive search over the
whole `valuationAnalysis` tree (robust to nesting-depth differences across
property types, no per-field path-tracing needed). **Deliberately scoped
to exactly these 6 named fields, not a blanket comment-tag sweep** — a
broader scan would have accidentally pulled in `ImageCaptionCommentDescription`
(photo captions, not real narrative).

Verified two ways (direct function call + real HTTP round-trip through
`POST /api/uad`): `otherNarrativeSections` went from 7→13 sections,
`allNarrativesCombined` now contains the CHOICEHome sentence. MH2 fixture
added to `backend/test/fixtures/uad36/`. Regression test locks in the
CHOICEHome capture plus the 3 universal comment fields on SF1. Two stale
count assertions updated only after manually inspecting the actual new
content to confirm they were legitimate increases, not regressions (SF1
narrative-block count 8→11, Condo1 19→22). Full suite: 131/131 passing.

**Feature gaps (Category A) built — DONE (2026-07-14).** Per explicit
scope decision: **capture/display only, zero scoring impact.**

- **Manufactured Home** — new `siteAndImprovements.manufacturedHome`
  object (manufacturer, widthType, HUD certification/data-plate booleans,
  certification label IDs array, serial number, installed date, skirting,
  financing programs array). Real xPaths confirmed against both MH2's
  actual XML and the G-1 cross-reference guide (exact agreement).
  Subject-level only — comp-level MH data deliberately NOT captured (all 4
  MH2 comps have it too, cheap to add, but no display plan existed for it;
  skipped to keep scope tight rather than ship inert unused data).
- **Cost Approach** — new top-level `result.costApproach` object (cost
  analysis/method types, depreciated cost total, site value, value
  indicated by cost approach). Subject-level only by nature (whole-appraisal
  valuation method, no per-comp equivalent).
- **Site Influences** — new `siteAndImprovements.siteInfluences` array
  (type/proximity/impact/description per entry).
- **Boolean-stringification bug avoided, not introduced:** `hudCertified`/
  `hudDataPlateAttached`/`skirting` go through a new `yesNo()` helper
  before reaching `kv()` — `kv()`'s falsy-check would have silently hidden
  a raw `false` value entirely (a real "No" reading as "field missing").
- **Zero scoring impact — verified, not assumed:** dedicated test confirms
  none of the three new field names appear anywhere in `scoring.js`'s
  `FIELD_GROUPS` (scoring only ever iterates that fixed, explicit key
  list — no generic object-key iteration anywhere that could accidentally
  pick these up).
- **Frontend:** Manufactured Home + Site Influences render as new
  subsections in the existing Property tab (conditional, only when present
  — AI/PDF results simply lack the key, so nothing renders). Cost Approach
  is a new conditional tab, only appears when `result.costApproach` exists.

Verified live both directions: real MH2 sample shows all three sections
populated correctly; a synthetic AI/PDF-shaped fixture confirms the
Property tab renders cleanly with no empty sections and no Cost Approach
tab. 5 new regression tests, full suite 137/137 passing, frontend
production build clean. Committed.

**Status: all three MH2-discovered feature gaps closed. Both the
narrative-scanning compliance gap (Category B) and the field-mapping/
display gaps (Category A) are resolved as of 2026-07-14.**

---

## 2-4 unit property testing — real findings (2026-07-14)

Continuing the property-type testing pattern. User uploaded the 2-4-unit
sample and reported many Compare Homes fields blank (Proximity, List
Price, Listing Status, Transfer Terms, Contract Date, Days on Market,
Attached/Detached, Property Rights Appraised, Site Influence, Year Built,
GLA, Construction Method, Heating).

**Root-cause bug found, explaining 8 of the reported fields at once —
FIXED.** This 2-4-unit sample is a real duplex: `IMPROVEMENT[0]`/`[1]` are
two genuinely different dwelling units (2BR/1BA each, C4/Q5). The mapper's
existing `IMPROVEMENT`-array handling didn't account for multi-unit
properties, leaving GLA/bedrooms/bathrooms/condition/quality/heating/
design blank.

**Key discovery: UAD 3.6 already has purpose-built property-level
aggregate fields for exactly this scenario** — not left as an unsolved
problem for us to guess at:
- `PROPERTY_DETAIL/TotalFinishedAreaOfAllLivingUnitsIncludingADUAreaMeasure`
  (verified: 1728 sf = Unit 1's 864 + Unit 2's 864 — a real independently-
  computed aggregate, not a coincidence)
- `PROPERTY_DETAIL/OverallConditionRatingCode` / `OverallQualityRatingCode`
  (real appraiser-supplied whole-property ratings)
- No aggregate exists for bedroom/bathroom counts — summed across all real
  dwelling units instead (unambiguous, correct call) — **caught and
  avoided a real bug where a comp's shed/outbuilding would have polluted
  the sum** if not filtered to actual dwelling units only.

**Decision: Option A (use real aggregates + summing) over Option B (pick
one unit's values, mirroring the `getService`/`firstComparable` precedent)
or Option C (new per-unit schema shape).** Option B was concretely wrong
for GLA (would report 864 instead of 1728, understating the property by
half) and only coincidentally correct for condition/quality in this one
sample — a case where units don't match would silently misreport one
unit's rating as the whole property's. Option C is real, valuable future
work (per-unit breakdown) but bigger scope than fixing blank fields — not
done now, doesn't foreclose it later. **Same underlying principle as the
`roomsBelowGrade` exclusion and `noUsableData` guard: a wrong-looking-
plausible value is worse than a visible blank.**

No schema structural change — "the subject" stays exactly one set of
`siteAndImprovements` values; the values themselves become real
property-wide truths instead of (incorrectly) per-unit numbers. Existing
`backfillConditionQualityFields` mechanism fills interior/exterior
automatically — zero `scoring.js` changes needed.

**Also fixed: `yearBuilt` hardcoded blank** — a separate, pre-existing,
universal bug (not 2-4-unit-specific), just surfaced by this investigation.

**Deferred fields — `heatingCooling`/`designStyle`, decided as
DELIBERATELY LEFT BLANK for multi-unit properties.** Checked individually:
neither has a `PROPERTY_DETAIL`-level aggregate the way GLA/condition/
quality do (both buildings happen to match in this sample — "Ranch" /
"None" heating — but that's specific to this data, not general). Two
options considered: (1) fall back to first unit's value — same guessing
risk already ruled out for GLA/Option B, rejected; (2) leave blank until a
real signal exists for representing "the property's" heating/design when
units can legitimately differ — **chosen**. Documented as a deliberate
decision in code comments, not an oversight.

**Two items investigated and resolved as NOT bugs:**
- **Property Rights Appraised** — re-checked directly, `subject.propertyRights`
  and all comps' `feeSimple` return "Fee Simple" correctly for this sample;
  `buildSubjectValues` reads the real field, not hardcoded blank. Could not
  reproduce as blank anywhere in the pipeline — possibly a different file
  (`2to4unit_v2`) or a different field with a similar name. Deprioritized,
  not chased further.
- **Comp-side Proximity** — real, different root cause than assumed:
  `comp.proximity` (distance to subject, e.g. "1.1 Miles") IS captured
  correctly in `result_json` for every comp, every property type — but
  **has no display surface anywhere in the app at all**, UAD or AI/PDF.
  Not an extraction bug — genuinely useful data that was simply never
  wired into Compare Homes' `FIELD_GROUPS`/display. Standalone, non-
  UAD-specific gap, worth adding as its own follow-up (not urgent, not
  blocking anything).

**Remaining, NOT yet built — 6 genuine feature gaps** (same category as
MH2's Manufactured Home/Cost Approach/Site Influence): List Price,
Listing Status, Transfer Terms, Contract Date, Days on Market,
Attachment Type/Construction Method. Real data confirmed present in the
XML, zero schema representation. Documented, not implemented — awaiting
the same kind of scope decision as MH2's gaps.

Verified: direct call, real HTTP round-trip, live browser screenshots, all
single-unit samples confirmed unaffected. 147/147 tests passing.

**PDF-path regression check (2026-07-09):** confirmed no regression from
the UAD upload changes. Real-browser test with a synthetic PDF fixture
("Jane Fixture"/"Fixture Bank") showed `isZipFile()` correctly routes PDFs
to the unmodified `/analyze` path, not `/uad` — the routing decision (the
actual risk from today's changes) is confirmed intact. The test then hit
`400: "Your credit balance is too low to access the Anthropic API"` — a
**pre-existing account billing issue, unrelated to any code changes**, not
a regression. Full render-to-completion verification of the PDF path is
blocked on restoring Anthropic API credits (console.anthropic.com → billing)
— re-run the same check once credits are restored for full confidence.

---





This project also has a dedicated **claude.ai Project ("AppraisalIQ —
Testing/QA Agent")** for designing test strategy/coverage discussions. Use
that Project for reasoning about test design; use Claude Code here in VS
Code for actually writing/running tests. Keep both in sync.

**Note (2026-07-29 CompCheck rename):** this claude.ai Project's name still
says "AppraisalIQ" — that's a setting on claude.ai itself, not something
this repo's files control, so it needs to be renamed manually on claude.ai
separately from this code change.

**Testing focus areas:**
1. New code paths about to be built — UAD 3.6 XML/ZIP ingestion and PDF
   report generation are the highest-risk areas since they're new, not
   regression risk on existing code
2. Scoring logic edge cases — numeric/ordinal/categorical field thresholds,
   Fair Housing tiered weighting, the `noUsableData` guard
3. Regression risk — any change to `scoring.js` or `aiAnalysis.js` should
   trigger a defined regression suite (54 backend tests currently exist and
   pass — confirm this suite actually covers the areas above, not just
   incidentally passing)

**Open questions not yet tested** (flagged during code review):
- ~~Sign/polarity (+/-) preservation on net adjustment values~~ — **DONE
  (2026-07-08).** Full pipeline walkthrough done via Claude Code: AI
  extraction (Stage 1) is inherently non-deterministic/untestable; JSON
  parsing (Stage 2) doesn't touch sign; scoring (Stage 3) was found to be
  sign-agnostic by accident (`parsePct` strips sign, so flagging severity is
  unaffected by a dropped sign — good for score correctness, but meant a
  sign bug was previously invisible); **display (Stage 4) had zero
  protection** — a dropped sign would show a comp's adjustment in the wrong
  direction with no cross-check. Fixed with 22 new tests (8 regression +
  14 for the new check) and a new `checkAdjustmentArithmetic` consistency
  check (see Actual File Structure section above) that catches this class
  of error where it's actually checkable. Full suite: 76/76 passing.
- How often the JSON truncation-repair path in `parseModelJson` actually
  triggers on narrative-heavy forms (near the 8000 max_tokens cap)
- ~~Whether the reduced weight (5 pts) for economic-proxy Fair Housing
  language is meaningfully distinct in practice~~ — **VALIDATED, no changes
  needed (2026-07-08).** Ran real scenarios through `computeScore` via
  Claude Code. Findings:
  - The 30-point Fair Housing cap and the 40-point "review" threshold are
    the load-bearing design: economic-proxy language can accumulate to
    match or exceed a direct flag's raw point contribution, but it can
    **never on its own** cross into "review" on a clean-comp report — the
    cap sits strictly below the threshold. Only direct coded language
    (via the score floor) or actual comp-quality risk can trigger "review."
  - Confirmed with real numbers: 6 boilerplate economic-proxy sentences
    (35 raw pts, capped to 30) still land on "approve," while a single
    minimal direct-language sentence (15 pts, floored to 40) lands on
    "review" — a full recommendation-band gap that holds regardless of
    boilerplate volume.
  - Edge case worth knowing (not a flaw): maxed-out economic-proxy language
    combined with even minor real comp risk (avgCompScore=10) can land at
    the identical score/recommendation as a single direct flag on an
    otherwise-clean report (both = 40/review). The underlying `flags` array
    and `scoreExplanation` text still separately list direct vs.
    economic-proxy language, so a reviewer can always see which kind of
    language actually drove the score.
  - **New finding, worth a decision:** a single sentence can trigger
    multiple flags — e.g. "unemployment rate" matches both the
    `'unemployment'` pattern and the more specific `'unemployment rate'`
    pattern (confirmed: 2 flags, 10 raw pts from one sentence, not 5).
    `alreadyFlagged` prevents the *same* pattern re-firing but doesn't
    dedupe *different* patterns matching within one sentence. Not yet
    decided whether this is intended (separate audit-trail entries per
    pattern) or should be deduped to one flag per sentence/span — open
    question, no urgency.

**Working conventions for test design:**
- Flag edge cases explicitly rather than assuming "the obvious case is covered"
- Walk through reasoning per field type when proposing test cases — don't
  just list generic assertions
- One topic at a time for complex logic — don't design tests for all three
  field types (numeric/ordinal/categorical) in one pass

---

## How to Work With Me

- Ask 1–2 clarifying questions before big changes rather than assuming
- Walk through complex logic (like scoring thresholds) one piece at a time, explain reasoning — don't just output boilerplate
- This context is shared with the claude.ai "AppraisalIQ — Coding Agent" Project (name pending manual rename on claude.ai, see the CompCheck rename note above) — keep both in sync when priorities change
