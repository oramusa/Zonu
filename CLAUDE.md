# AppraisalIQ — Coding Agent Context

**Role:** Coding Agent for AppraisalIQ. This file is auto-loaded by Claude Code — keep it current as the codebase evolves.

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

## Actual File Structure (verified 2026-07-07)

Backend files live in `backend/src/`. Confirmed real files:

- **`scoring.js`** — the risk scoring engine. Already at **v3**. Weighted,
  field-specific thresholds (sourced to Fannie Mae CU/USPAP), Fair Housing
  penalty integrated directly into score, full audit-trail explanation
  builder, tiered Fair Housing weighting (direct coded language vs.
  lower-confidence economic-proxy language), `noUsableData` guard that
  forces failed extractions to the highest-risk band instead of defaulting
  low. Mature, documented, functioning.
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
3. **Report generation — confirmed not started, elevated priority.**
   Verified (2026-07-07): no PDF/report library in either package.json, no
   `generateReport`-style function anywhere, no download/export UI. Today,
   "the report" is only a live UI rendering (`ResultView` in `App.jsx`) of
   the JSON stored in `analyses.result_json` — no portable artifact exists.

   **Why this matters more than originally ranked:** this is likely a
   prerequisite for institutional sales, not just a nice-to-have feature.
   AMCs/lenders need a portable artifact (PDF) to attach to loan files and
   archive — not a link to a live app session. LL-2026-04 (Aug 6, 2026) and
   Freddie Mac Bulletin 2025-16 both imply audit trails need to be
   exportable/preservable, not just viewable live.

   **Rough scope:**
   - Input: existing `result_json` from Postgres — no new data needed
   - Output: PDF export, likely via `puppeteer` (render existing HTML/UI
     structure) or `pdfkit` (programmatic) — needs a decision
   - Content: mirror what `ResultView` already shows (Summary, Flags,
     Compare Homes, Fair Housing) as a static, timestamped document
   - Trigger: on-demand ("Download Report" button) is simplest — likely
     doesn't need a new BullMQ worker, could be a synchronous endpoint
     unless generation proves slow enough to need queuing

4. **Agent pipeline build-out — remaining scope, deprioritized relative to
   report generation.** Note: `scoring.js` and `aiAnalysis.js` currently
   run as part of one main analysis queue (`queue.js`), not yet as discrete
   per-stage workers. Splitting them into separate BullMQ stages is
   architectural cleanup, not a functional gap — hold off until there's a
   concrete reason (e.g. wanting to re-score without re-extracting, or
   institutional audit requirements needing independently-logged stage
   outputs). Don't build six separate workers preemptively.
   - **Real missing piece: UAD 3.6 XML/ZIP ingestion** — hard deadline
     Nov 2, 2026 (GSE mandate). Currently only PDF ingestion exists via
     `aiAnalysis.js`. This is unavoidable, deadline-driven work.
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

## Open Questions for Testing/QA (flagged during code review, not urgent bugs)

- Confirm sign/polarity (+/-) on net adjustment values survives extraction →
  scoring correctly; the aiAnalysis.js prompt calls this "a serious
  extraction error" if dropped, suggesting it was a real bug historically
- Determine how often the JSON truncation-repair path in `parseModelJson`
  actually triggers on narrative-heavy forms (near the 8000 max_tokens cap)
- Sanity-check whether the reduced weight (5 pts) for economic-proxy Fair
  Housing language is meaningfully distinct in practice, or gets lost in
  the noise against direct coded-language flags (15 pts)

---

## How to Work With Me

- Ask 1–2 clarifying questions before big changes rather than assuming
- Walk through complex logic (like scoring thresholds) one piece at a time, explain reasoning — don't just output boilerplate
- This context is shared with the claude.ai "AppraisalIQ — Coding Agent" Project — keep both in sync when priorities change

- Backend: `cd backend && npm run dev` (needs Postgres + Redis running).
  Worker: `npm run worker`. Bulk poller: `npm run bulk-poller`.
- Frontend: `cd frontend && npm run dev` (Vite, default port 5173).
- Backend tests: `cd backend && npm test` (Node's built-in test runner,
  zero extra dependencies — add new tests the same way).

## Handling real appraisal PDFs

Never render real appraisal PDF content (via the Read tool or by pasting)
directly into a chat transcript — appraisals contain PII (borrower names,
addresses, income). For any accuracy validation against real PDFs, use
direct API-call scripts (see `backend/validation/`) that write results to
gitignored output folders, not chat.
