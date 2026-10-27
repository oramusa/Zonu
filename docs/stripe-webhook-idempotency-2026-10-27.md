# Stripe billing replay fix — 27 October 2026

Follow-up final review, fresh test totals, actual PostgreSQL startup limitation and actionable legacy reconciliation: [PR5 final review](pr5-billing-final-review-2026-10-27.md). Results below describe the initial implementation validation.

## Source and scope

Repository: oramusa/Zonu. Fresh main: d5a689d8a71d4ae67dc0b26a4518378ab8150401. PR #4 remains open/draft, head 35d657a00a70618622ac9bcdd7f0c9a31370c724. Billing branch: codex/stripe-webhook-idempotency-20261027, based on that exact head. This is a stacked follow-up; it preserves #4 sharing, capacity, PDF, unscored-result and main GSE/FHA policy/provenance code. No pricing, grants, live balances or subscriptions were changed.

Before editing, the existing locally signed replay diagnostic reproduced HTTP 200 twice, 2400 cents balance and two ledger records for one 1200-cent payment. After the fix, the same diagnostic returns 200 twice, 1200 cents and one ledger record. No Stripe account/API call, real payment, email or paid AI call was made.

## Behavior and transaction boundaries

`src/stripeBilling.js` uses a committed Stripe event ID, unique Checkout session, unique optional PaymentIntent and account row lock. Event receipt, purchase identity, balance, linked ledger entry and subscription watermarks are committed in one database transaction. Exceptions roll back all writes and return retryable 503. Successful duplicate delivery returns 200, including when provider reads are unavailable for an already committed event. Raw-body signature verification is retained. Credit processing still requires server-created credit-pack metadata, paid status, positive integer amount and USD. Asynchronous paid Checkout completion is supported without crediting an unpaid completion.

Subscription Checkout, invoice.paid and invoice.payment_succeeded share invoice and subscription-period receipts. The invoiced non-prorated configured-price line supplies the period; the current retrieved subscription period is never substituted for an older invoice. Current and older Stripe invoice line shapes are supported. Missing, paginated or ambiguous invoice evidence fails closed for review. Subscription metadata is now set when creating Checkout so an initial invoice delivered first can resolve its account. Duplicate period delivery does not reset consumed usage. Local lazy-cycle reset timestamps are also respected. Older periods/events, canceled subscriptions and superseded subscriptions cannot move an account backwards. A valid newer subscription can replace an older one without changing policy. Existing allowance of five and credit amounts/prices remain unchanged.

Unique identity conflicts are held for review, not credited. Unsupported legacy or ambiguous invoice cases can return 503 and require operational reconciliation; they are not silently acknowledged as financially processed.

## Migration and release sequence — NOT executed live

1. Merge/review PR #4 first. Retarget this stacked PR from the #4 branch to main, reconcile ancestry if #4 was squash-merged, inspect the final diff and rerun tests before merging this follow-up. Do not merge this follow-up into the #4 working branch.
2. Apply #4 prerequisites in order: `20261007_auth_version.sql`, `20261026_email_verification.sql`, then this `backend/db/migrations/20261027_stripe_idempotency.sql`. New schema must exist before the paired backend handles webhooks. No live migration has been run here.
3. BEFORE recording the new billing cutover, pause delivery and stop/drain every old webhook consumer and other old billing writer. Old and new handlers must not write concurrently: an old handler could otherwise credit a new session after the cutoff without recording its identity. Preserve pending deliveries for controlled retry. Do not restore an old non-idempotent handler while delivery is active.
4. Apply the additive migration once, then verify repeat application leaves the cutover unchanged and balances/ledger intact. Deploy only the reviewed paired backend, validate the isolated test environment, reconcile held legacy identities and resume deliveries under a separately authorized release procedure.

The migration creates event, purchase, invoice, period and subscription-state tables with unique constraints and a persistent DB-created second-resolution cutoff. Existing account billing-cycle timestamps seed observed watermarks only; they do not prove historical payment processing. No old account/ledger rows are deleted or balances reduced. The schema file includes the same additive DDL for fresh installations.

### Legacy reconciliation is a release gate

Old ledger reason strings do not establish a reliable payment identity. Historical financial records are NOT declared verified or deduplicated. An unknown pre-cutover Checkout session (including one created before cutover but paid afterward) is held with 503 and rollback instead of risking a second credit. Same-second objects can conservatively be held too. An old invoice that could advance/reset the observed period is held; an old invoice that cannot cause a grant is acknowledged without changing allowance/status. This conservative policy can delay legitimate old purchases/renewals until reviewed.

Before customer payment traffic, an authorized operator must reconcile trusted Stripe session/PaymentIntent and invoice records against authoritative ledger/account evidence. Proven already-credited purchases can be recorded in `stripe_credit_purchases` with provenance `legacy-reviewed` and linked original ledger IDs; this is an authorized separate data operation, not an automatic inference from free text. Conflicting identities, old unpaid/uncredited purchases and duplicate historical balances require an explicit accounting decision. Do not move the cutoff backward, automatically reduce balances, or acknowledge unknown held payments as processed. This patch performs none of those data operations. Confirm no shared legacy subscription IDs/account binding conflicts remain.

## Validation performed today

- Backend: `node --test --test-concurrency=2`: 373 passed, zero failed/skipped, including 31 new billing tests.
- Initial unrestricted parallel full run: 366/367 passed; an existing PDF queue child hit its 30-second resource timeout. That test passed independently; the complete bounded-concurrency suite above passed without changing/deleting tests or changing timeouts.
- Frontend: seven tests passed; lint and production build passed. Frontend source is unchanged.
- Signed replay diagnostic: balance 1200 / one ledger after two 200 responses.
- Auth browser smoke passed: cookies, login/logout/reset, shared print page and PDF.
- Synthetic real headless-shell browser flow passed: PDF/ZIP HTTP intake, SQL history, verified sharing/revocation, actual PDF render and CSV exports, unscored outputs and upload rights. AI, mail and Redis/worker transport are mocked. This is not real-provider accuracy or full default Chrome/runtime certification.
- Billing coverage includes sequential/parallel duplicate events, different event IDs for one purchase, PaymentIntent reuse, distinct purchases, rollback/retry, invalid signatures/payment eligibility, renewal event ordering, invoice aliases, legacy cutover and repeated migration, cancellation/supersession and preservation of consumed capacity/credits.

Default database tests use PGlite, which serializes connections. Parallel Promise deliveries therefore do NOT establish PostgreSQL multi-connection lock behavior. A real local PostgreSQL server was unavailable here. The same billing test can use an isolated schema on a dedicated disposable test database:

```bash
# Create this disposable DB separately; no production connection.
BILLING_TEST_DATABASE_URL=postgres://localhost:55432/appraisaliq_billing_test \
  node --test test/stripeBilling.test.js
```

Run from backend. The test enforces loopback host, port 55432 and a dedicated appraisaliq_billing_test[_suffix] database name; it creates/drops only its own random schema and uses a pool of eight connections. Supply test credentials locally without committing them. Real multi-connection race/rollback testing remains a release gate. Also validate endpoint event subscriptions/API payload version and configured Individual price in an isolated integration environment before customer use. Stripe's documented duplicate delivery and unordered-event behavior informed the identity/period guards: https://docs.stripe.com/webhooks .

No merge, deployment, live migration, customer data mutation or actual provider delivery was performed. PR #4's separate real-PDF accuracy, default Chrome, real Redis/worker and real email prerequisites still apply.
