# Form 1004 continuation-grid development check

Date: 2026-12-31 (Eastern). Baseline: `9dc690d`.
This is a targeted development check, not an independent vendor acceptance
benchmark or a production-readiness determination.

## Public development source

- [REALVALS public Form 1004 sample](https://realvals.com/wp-content/uploads/2019/04/1004_Appraisal_Report_Sample.pdf)
- SHA-256: `165f855a2065ca4fa49b273ade4964fb3400e6e39cc143b6aa67da48a5add1a4`
- PDF has 20 physical pages. The file is not committed.
- Read the relevant printed rows visually before comparing extraction:
  physical page 3 (parking), physical page 5 (continuation totals).

| Expected evidence | Source page | Expected / observed |
|---|---:|---|
| Garage capacity | 3 | 2 / 2 |
| Carport capacity | 3 | 0 / 0 |
| Comparable 4 net adjustment | 5 | 20,000 / 20,000 |
| Comparable 4 adjusted value | 5 | 516,000 / 516,000 |
| Comparable 4 site adjustment | 5 | explicit 0 / explicit 0 |
| Comparable 5 net adjustment | 5 | -56,000 / -56,000 |
| Comparable 5 adjusted value | 5 | 568,900 / 568,900 |
| Comparable 6 template-only slot | 5 | no populated comparable / no comparable emitted |

The baseline emitted only comparables 1–3. The continuation page contained
the explicit numbers 4, 5 and 6 on an overlaid text baseline separate from
the static header. The corrected parser reconstructs the physical header
from independently present words and checks that the numbers are consecutive.
It emits comparables 4 and 5, does not invent comparable 6, and retains
`partial_coordinate_grid` warnings on physical pages 4 and 5.

The blank-slot guard is deliberately text-layer-specific. It requires verified
column borders, missing sale price and GLA, and template-only words within the
physical column. A non-template word or an incomplete populated slot causes
the grid to be flagged as unverified rather than silently dropped. The guard
does not establish the absence of non-text graphical or scanned content.

The certification layout correction was separately verified on synthetic
text-layer fixtures with duplicate headings, repeated inspection dates,
checked/unchecked options, graphical X, unknown marks and missing dates.
The public sample has no extracted supervisory inspection dates; it does
not independently validate a populated supervisory date.

## Verification

- Python 3.12.16, pdfplumber 0.11.9: 108/108 regression tests passed.
- Node 24: 8/8 consistency-risk tests passed.
- Local extractor output remains preliminary and unscored; provider calls = 0.
- The targeted real-report fields above are not a full field-level benchmark.
- Independent, authorized ACI and TOTAL vendor exports are still required,
  with ground truth, provenance, negative controls and a holdout set.
- GitHub Actions billing lock and production deployment are not resolved here.

## Full isolated regression and review verification

- Full backend suite: **319/319** passed under Node 24. The environment
  used a synthetic JWT secret, no production environment variables and no
  external AI credentials. The 8 consistency-risk tests above are included.
- Frontend suite: **6/6** passed, including a new regression for continuation
  identities and certification dates in screen and print markup.
- Frontend lint and production build both passed locally.
- The public development PDF was passed from the Node extractor to Python
  and then rendered through the actual review and compare components in
  screen and print modes. Both showed five comparables, no fabricated sixth
  comparable, explicit zero, and an unscored result. Separately, the synthetic
  certification PDF displayed the two selected inspection dates and the
  signature/license verification disclaimer. These are server-rendered
  markup checks, not a physical browser or downloaded PDF export test.
- Total automated regression cases: **433** (108 Python, 319 backend,
  6 frontend). No application deployment, main-branch merge or billing change.
