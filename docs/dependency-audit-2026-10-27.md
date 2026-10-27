# Dependency security review — 27 October 2026

## Source, scope and provenance

Repository oramusa/Zonu. Freshly checked main: d5a689d8a71d4ae67dc0b26a4518378ab8150401. PR #4: 35d657a00a70618622ac9bcdd7f0c9a31370c724, open/draft. PR #5: 08bd0236fe739df1b0b646f988104ec96b375f5c, open/draft, still targeting #4's branch. Separate dependency branch codex/dependency-audit-20261027 starts from this #5 head; existing branches/user work were preserved. Production source, tests, pricing, capacity, balances, authentication, PDF logic and policy/provenance were not changed.

User-provided Mac evidence for exact PR #5 commit 08bd0236fe739df1b0b646f988104ec96b375f5c: PostgreSQL 14.18, Node 24.21.0, 36 billing tests passed, zero failed/skipped, including the real multi-connection lock-race case; temporary server stopped afterward. The user executed these checks and supplied the result. The assistant did NOT execute them on the Mac or independently inspect raw Mac log files in this turn. On that evidence the previously missing real-PostgreSQL billing check is closed for that commit. It is not a new Mac run of this dependency branch. Billing code/tests, pg and Stripe dependencies are unchanged here. The #5 final review document is updated in this dependency PR; #5 metadata also records the user's evidence without modifying its target/head.

Audit commands used: `npm audit --json` separately in backend and frontend. Initial clean #5 lockfiles reproduced the reported backend seven package findings (six high, one moderate); frontend added two high package findings. These are package-level counts, not nine independent exploits: Puppeteer ancestors inherit Zod/BiDi warnings. Machine-readable before/after evidence is in dependency-audit-evidence-2026-10-27.json.

## Every affected package

All application effects below are source-based reachability assessments, not successful exploit demonstrations. Severity is npm's package advisory classification. Dependencies in backend are production-installed even if a code path is not currently used; frontend findings are devDependencies.

| Package / severity | Before → after | Production/dev and actual application effect | Smallest compatible resolution used |
|---|---|---|---|
| body-parser / high | 1.20.8 → 1.20.9 | Production, via Express. Global express.json() in src/server.js precedes protected routes; raw Stripe-body parsing also uses Express. Advisory's malformed compressed-body DoS is relevant to the request-parsing surface even before auth. No exploit was sent to any deployed service. | Patch within Express's existing ~1.20.5 range; lockfile only, no parser behavior/config rewrite. |
| multer / high | 2.4.0 → 2.5.0 | Production direct dependency in analyze.js, uad.js and bulk.js. Advisory requires pending asynchronous fileFilter callbacks; these routes specify limits/storage but no async fileFilter. That exact exploit precondition was not found in current source. Upload parser is still a production boundary. | Raise existing major-2 minimum to ^2.5.0 and lock patched version. |
| ip-address / moderate | 10.7.3 → 10.7.5 | Production via express-rate-limit. Auth IP keys and AI fallback use IP processing; quadratic zone-string parsing is the advisory. Current server does not enable trust proxy and normal socket IPs are constrained; attacker control of an arbitrarily long candidate was not established. | Existing compatible major-10 patch from targeted lock update; preserve rate thresholds and key policy. |
| zod / high (backend) | 3.25.76 → 4.6.7 | Production transitive via chromium-bidi. Oversized invalid collection validation can consume memory. App does not import Zod directly; PDF export launches default Chrome/CDP, not a configured BiDi protocol. This review did not establish a public report-to-BiDi exploit path. | Upgrade supported Puppeteer parent rather than override Zod 3 with incompatible Zod 4. New BiDi declares ^4.6.5; normal resolution selects patched 4.6.7. |
| chromium-bidi / high inherited | 17.0.2 → 157.0.8090-0 | Production transitive, inherited from Zod, not a separate direct advisory. Default PDF CDP use limits demonstrated reachability but does not remove the installed vulnerable graph. | Puppeteer 25.13.0 supplies its own compatible BiDi protocol/validation graph. No arbitrary direct override. |
| puppeteer-core / high inherited | 25.12.0 → 25.13.0 | Production transitive, PDF rendering browser control; inherited BiDi/Zod finding. | Matching parent-selected core version; render/browser compatibility checked. |
| puppeteer / high inherited | 25.12.0 → 25.13.0 | Production direct, reportExport.js; default CDP path used. Parent advisory is inherited. | Same-major next minor ^25.13.0, not latest-major migration. Node >=22.12 support retained. Includes matching Chrome/headless-shell 155.0.8059.39. |
| vite / high aggregate | 8.0.16 → 8.1.6 | Frontend dev/build dependency, not bundled as a server in static production assets. Five advisories cover editor invocation (including Windows-specific cases), custom middleware cross-origin script behavior and non-Windows file-serving boundary conditions. Source vite.config.js only uses React plugin and API proxy; no custom middleware. Exposure depends on dev-server reachability/local editor/platform. Actual production hosting wasn't changed or audited. | First patched minor-line release outside <=8.1.5, retain major 8. Matching Rolldown/native optional bindings follow parent; Mac native install remains a target-platform check. |
| zod / high (frontend) | 4.4.3 → 4.6.7 | Dev-only through eslint-plugin-react-hooks / zod-validation-error; linting trusted repository source, not application request validation. Same Zod advisory, separate installed tree. | Targeted compatible major-4 transitive lock update; no linter configuration or plugin changes. |

Additional lock changes are the new Puppeteer browser installer/devtools/typed protocol graph and Vite Rolldown/platform binding graph; no unrelated top-level dependency upgrade or removed feature. No overrides, `npm audit fix`, `--force`, security-rule exclusion or suppressed advisory was used.

### Official advisory evidence

- body-parser: https://github.com/advisories/GHSA-27r3-jxmh-p828 (patched 1.20.9 / 2.4.0).
- multer: https://github.com/advisories/GHSA-q7qp-rjg7-q26m (patched 2.5.0; async filter precondition).
- ip-address: https://github.com/advisories/GHSA-rxp7-6hxx-x8q5 (patched 10.7.4 or newer).
- Zod: https://github.com/advisories/GHSA-mrhx-c7xc-m3w5 (patched 4.6.6 or newer).
- Vite/editor: https://github.com/advisories/GHSA-698v-4r3x-3vcv ; https://github.com/advisories/GHSA-r825-w8mm-5pxw ; https://github.com/advisories/GHSA-587h-7wmj-h5pm .
- Vite/middleware and filesystem: https://github.com/advisories/GHSA-9jrq-w75r-8gcw ; https://github.com/advisories/GHSA-rq7h-c2jc-7f22 .
- Parent release compatibility: https://github.com/puppeteer/puppeteer/releases/tag/puppeteer-v25.13.0 ; https://github.com/vitejs/vite/releases/tag/v8.1.6 . Installed package metadata was also inspected to confirm required dependency ranges and engines.

## Validation on the dependency branch

Assistant environment: Linux x86_64, Node 24.22.1, npm 11.9.0. This is distinct from the user's Mac run.

- Both backend and frontend `npm ci --no-audit --no-fund` passed with PUPPETEER_SKIP_DOWNLOAD=true; matching headless-shell installed explicitly for synthetic browser checks. No real provider keys/services were used.
- Fresh `npm audit --json`: backend **0**, frontend **0**, all severity counts zero. No unresolved audit findings remain at this snapshot; this is not a guarantee against unknown vulnerabilities.
- Full backend `node --test --test-concurrency=2`: 378 total, **377 passed, 0 failed, 1 skipped**. The skip is specifically real PostgreSQL because this cloud runtime has no usable non-root local server. Do not substitute it for the user's separately attributed Mac evidence.
- Frontend: **7 passed, 0 failed**, ESLint and Vite build passed. Backend has no lint/build scripts; no invented backend lint/build success is claimed.
- Updated Puppeteer/Chrome 155.0.8059.39: auth browser smoke, synthetic PDF/ZIP → HTTP/PGlite → history → verified sharing/revocation → actual PDF/CSV export flow and report presentation/render smoke all passed. Incomplete output stayed unscored; Team bypass checks and bulk rollback assertions passed. AI, mail and worker transport were mocked. This was real headless-shell rendering, not a real paid AI/email/Stripe or default Mac Chrome test.

## Merge readiness and launch prerequisites

Recommendation: PR #4 → PR #5 → this dependency PR, each after review. The real PostgreSQL verification blocker on exact #5 head is closed on user-supplied Mac evidence; no new code merge blocker was found in this dependency review. Keep drafts until review; no merge was performed. After each upstream merge, retarget only the next PR, handle squash ancestry if applicable, inspect the resulting diff and rerun affected checks. Do not deploy the intermediate dependency-vulnerable versions to customers.

This dependency change has no new migration. Existing order remains 20261007_auth_version.sql → 20261026_email_verification.sql → 20261027_stripe_idempotency.sql. All old billing writers must stop before recording cutoff, and the billing migration must precede paired backend. None was run live.

Customer-launch gates remain: authorized legacy payment reconciliation (history was not accessed or assumed empty); configured/isolated webhook event/price/API-payload validation; real Redis/worker/PostgreSQL/default Chrome runtime flow; authorized real-PDF source/output comparison and separately authorized real email/provider checks. On the Mac, rerun npm ci, lint/build and PDF rendering with the updated Vite/native dependencies and matching Puppeteer browser before release; the earlier Mac billing evidence does not certify this new browser/native install. Retain appraiser review and the documented incomplete UAD/FHA schema/case-history limitations; no certification or general production-readiness guarantee is made.

No live data/balance/subscription changes, payment/Stripe API, real email, paid AI, merge, deployment or live migration occurred.
