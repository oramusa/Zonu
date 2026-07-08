# AppraisalIQ (1004 Appraisal Analyzer)

AI-powered review tool for Fannie Mae Form 1004 appraisals: flags risky comps,
computes a deterministic risk score, and screens narratives for Fair Housing
exposure.

## Structure

- `backend/` — Node/Express API (ESM, `type: module`). Postgres (`appraisal_db`)
  + Redis/BullMQ for async AI processing.
- `frontend/` — React (Vite), no build-step transforms beyond JSX — code style
  uses `var`/function expressions, not arrow functions/`let`/`const` classes.
- `frontend/public/landing.html` — static marketing page, embedded via
  `<iframe>` inside the logged-out app shell. Any link inside it that should
  navigate the real page (not just the iframe) needs `target="_top"`.

## Architecture notes

- **Fair Housing detection is deterministic, not AI-judged.** The AI model
  (`backend/src/aiAnalysis.js`) only extracts structured data and verbatim
  narrative text. All Fair Housing term detection/scoring happens in
  `backend/src/scoring.js`'s rule engine, which uses a fixed, versioned term
  list with named regulatory sources (HUD, CFPB, Fannie Mae) so results are
  reproducible and auditable. Do not add Fair Housing judgment back into the
  AI prompt — extend `FAIR_HOUSING_TERMS`/`FAIR_HOUSING_WORD_PAIRS` in
  `scoring.js` instead.
- Two AI extraction paths share the same `SYSTEM_PROMPT`: real-time single
  upload (`queue.js`) and bulk (`bulkPoller.js`, Anthropic Batch API). Keep
  them behaviorally identical — both call into `aiAnalysis.js`.
- Accounts/plans (`individual` / `team` / `enterprise`) are enforced in
  `db.js` (e.g. `addAccountMember`, `createTeam`) as well as gated in the
  frontend — treat the backend check as the source of truth, the frontend
  check as UX only.

## Running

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
