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

## Deployment order

1. Apply the additive migration **before deploying the backend**:

   ```bash
   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f backend/db/migrations/20261007_auth_version.sql
   ```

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
npm run build
cd ../backend
npx puppeteer browsers install chrome-headless-shell
npm run test:auth-browser
```

- All 218 backend tests pass, including 13 new auth-security tests.
- New database tests run actual PostgreSQL SQL and transactions in isolated
  PGlite. The serialized pool adapter tests one-time consumption for racing
  calls, but does not emulate competing independent PostgreSQL connections.
- Chromium smoke verification exercises the built React UI against real auth
  routes with synthetic users: login, HttpOnly isolation, reload, localStorage
  cleanup, landing-page recognition/logout, fragment reset, new login and app
  logout. No external email, Stripe, AI or customer database is used.
- Production frontend build passes. Frontend lint still fails on existing
  issues (44 errors, 28 warnings versus the upstream baseline's 45 errors,
  29 warnings); no new rule/severity counts were introduced. A complete
  frontend lint cleanup is outside this authentication change.
- Live database migration, real email delivery and production deployment have
  **not** been performed or verified.

References: [Resend send-email API](https://resend.com/docs/api-reference/emails/send-email),
[Express response cookies](https://expressjs.com/en/4x/api/#res.cookie),
[MDN Set-Cookie](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Set-Cookie).
