# Authentication security update — 2026-10-07

Passwords remain bcrypt hashes with the existing 12-round production setting
and existing server-side password-strength policy. This change addresses reset
credential exposure, reset delivery, session revocation and browser storage.

## Resulting behavior

- Signup/login set a host-only `appraisal_session` cookie with `HttpOnly`,
  `SameSite=Lax`, `Path=/api` and `Secure` in production. The response body no
  longer contains a JWT. Existing Bearer tokens remain accepted by protected
  routes subject to expiry, logout revocation and account session-version checks.
- The app restores its session through `/api/auth/me`. Both the app and static
  landing page remove the previous `appraisal_auth_token` localStorage entry.
- Cookie-authenticated writes require the configured frontend Origin. Browser
  writes from other origins, including login requests, are rejected. CORS only
  permits that frontend origin with credentials; signed server webhooks continue
  to work without a cookie or browser Origin.
- Password-reset links are delivered through Resend. The raw reset token is
  never returned by the API or logged, including in development. Provider errors
  are sanitized so an echoed email body cannot expose the credential in logs.
- New reset links use `#token=…`, which is not sent in web-server requests or
  Referer headers. The app also accepts older `?token=…` links and removes the
  token from the address bar after reading it.
- Reset-token consumption, password replacement, session-version increment and
  invalidation of all outstanding reset links commit in one transaction. Every
  earlier browser/Bearer session is rejected afterward; a newly authenticated
  session uses the new version. A failed database write rolls back all changes.
- A reset request returns a generic response for known and unknown addresses.
  If sending is unconfigured, both receive the same 503 response and no token
  is created. Provider delivery failures are logged without recipient or token
  details and use the same generic response body. Response timing is not
  guaranteed to be identical for registered and unregistered addresses.

## Additional hardening and lint cleanup

- Legacy `/history/shared` now honors explicit recipient grants, matching
  `/history/shared-with-me`. A `shared` flag alone grants no cross-account access.
- ZIP extraction rejects traversal, absolute paths, symlinks, duplicate file
  targets and overwrites. Limits are 10,000 entries, 2 GiB per expanded file
  and 4 GiB total, counted from actual streams as well as metadata.
- CSV exports prefix formula-like text with an apostrophe; numeric values
  remain numeric. Successful signups count toward a separate 10-per-15-minute
  IP limit. Login rejects malformed credential types.
- Shared report helpers and tooltip components now live in their own modules.
  Hook setters use native destructuring and callback dependencies are complete.
- Security updates include bcrypt 6, Multer 2.4 and Puppeteer 25.12, plus
  compatible lockfile updates. Use Node **22.12 or newer**; Node 24 is recommended.

## Deployment order

1. Apply the additive migration **before deploying the backend**:

   ```bash
   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f backend/db/migrations/20261007_auth_version.sql
   ```

   Alternatively, from `backend/`, with `DATABASE_URL` set in your environment
   or local `.env`, run `npm run db:migrate:auth`. The script refuses to run
   without an explicitly configured database URL.

   It adds `users.auth_version INTEGER NOT NULL DEFAULT 0`; it does not replace
   passwords or delete account data. Fresh databases get the column from
   `backend/db/schema.sql`. The migration is safe to run twice.

2. Set the following backend environment variables in the secret/environment
   manager, alongside the application's existing database/JWT/provider settings:

   | Variable | Value |
   | --- | --- |
   | `NODE_ENV` | `production` |
   | `FRONTEND_URL` | Actual frontend origin, using HTTPS; no trailing app path |
   | `RESEND_API_KEY` | Resend key authorized to send transactional email |
   | `AUTH_EMAIL_FROM` | Sender address on a domain verified in Resend |

   Do not commit real secrets or paste them into a PR. No Resend account, paid
   plan, sender domain, DNS record or production environment was changed by
   this code update. SMTP/domain verification and real inbox delivery still need
   to be completed with the actual account before enabling production resets.

3. Serve the frontend and route its **same-origin `/api/*` requests** to the
   backend, preserving Origin and Set-Cookie headers. Vite's development proxy
   routes `/api` to `http://localhost:3000`; the default development frontend
   origin is `http://localhost:5173`. Frontend/backend on unrelated sites are
   intentionally unsupported by the `SameSite=Lax` session configuration.

4. Deploy the backend and built frontend together. Existing browser sessions
   stored in localStorage require one new login after this storage migration.
   Login/signup API clients must now consume the Set-Cookie response instead
   of a `token` property in the JSON body. A password reset also requires all
   devices to log in again. If rolling back application code, the extra database
   column can remain; removing it is unnecessary.

## Verification

```bash
cd backend
PUPPETEER_SKIP_DOWNLOAD=true npm ci
JWT_SECRET=test-only-secret-for-auth-regressions npm test
cd ../frontend
npm ci
npm run lint
npm run build
cd ../backend
npx puppeteer browsers install chrome-headless-shell
npm run test:auth-browser
```

- All 234 backend tests pass, including authentication, sharing, adversarial ZIP,
  CSV and memory/disk multipart-upload regression coverage.
- New database tests run actual PostgreSQL SQL and transactions in isolated
  PGlite. The serialized pool adapter tests one-time consumption for racing
  calls, but does not emulate competing independent PostgreSQL connections.
- Chromium smoke verification exercises the built React UI against real auth
  routes with synthetic users: login, HttpOnly isolation, reload, localStorage
  cleanup, landing-page recognition/logout, fragment reset, new login and app
  logout, plus print-page rendering and a substantive PDF. No external email,
  Stripe, AI or customer database is used. The current smoke run used Chromium
  153 via `PUPPETEER_EXECUTABLE_PATH`, because the environment could not download
  Puppeteer's pinned Chromium 154 build.
- Production frontend build and lint pass: zero lint errors or warnings.
- Backend and frontend `npm audit` report zero known vulnerabilities at the
  time of verification. This is a dependency advisory check, not a guarantee
  that the application has no vulnerabilities.
- Live database migration, real email delivery and production deployment have
  **not** been performed or verified.

References: [Resend send-email API](https://resend.com/docs/api-reference/emails/send-email),
[Express response cookies](https://expressjs.com/en/4x/api/#res.cookie),
[MDN Set-Cookie](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Set-Cookie).
