# Field-mapping validation harness

Drop real 1004 appraisal PDFs into `fixtures/` (this folder is gitignored —
never commit real PDFs here, they contain PII).

Run:

```
cd backend
node validation/run.js
```

This runs each PDF through the same extraction (`aiAnalysis.js`) and scoring
(`scoring.js`) code paths the app uses, and writes:

- `output/<filename>.json` — full extracted + scored result, one per PDF
- `output/_summary.md` — a table of quick stats (comp count, score, flag
  counts, missing-value warnings) to triage which files need the closest
  manual review first

`output/` is also gitignored, since the extracted JSON contains the same PII
as the source PDFs.

## Review process

For each file, open the source PDF next to its matching JSON and check:

- Comp count matches what's on the form (including addenda pages)
- Sale prices, adjustments, and GLA values match
- `narrativeTexts` fields are copied verbatim, not summarized or edited
- Flags in the summary table (0 comps, missing appraised value) usually
  indicate an extraction failure — check those first

Track mismatches in whatever format works for you (a copy of `_summary.md`
with a "correct/incorrect" column works fine) — no PII from that tracking
sheet should leave this gitignored folder either.

## PDF consistency update (2026-10-07)

See `../../docs/pdf-extraction-consistency.md`. The harness shares the validated
finalizer with the worker/batch poller. Arithmetic consistency is not independent
PDF verification. Existing outputs are skipped; move old output JSON out of the
ignored output folder before an explicit paid re-extraction.
# MVP safety flow (2026-10-26)

Build the frontend, then from `backend/` run:

```sh
node --experimental-test-module-mocks validation/mvpFlowSmoke.mjs
```

Uses a temporary PGlite database and real Chromium headless-shell. AI/queue/email
transports are mocked; no paid provider call, live DB or email is used. Exercises
browser uploads, SQL history, email ownership, share revocation, real PDF/CSV
exports, unscored outcomes and Team/bulk capacity. See
`docs/mvp-safety-integration-2026-10-26.md` for scope and rollout prerequisites.
