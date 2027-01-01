import 'dotenv/config';

export const config = {
  port: process.env.PORT || 3000,
  anthropicApiKey: process.env.ANTHROPIC_API_KEY, // NEVER expose this to the frontend
  databaseUrl: process.env.DATABASE_URL,
  redisUrl: process.env.REDIS_URL || 'redis://localhost:6379',
  // Cap on simultaneous in-flight AI provider calls. Tune based on your rate limits / cost tolerance.
  queueConcurrency: parseInt(process.env.QUEUE_CONCURRENCY || '10', 10),
  maxFileSizeMb: 15,
  // UAD 3.6 delivery ZIPs (XML + human-readable PDF + images folder) are
  // spec'd up to 60MB (see CLAUDE.md's UAD 3.6 reference notes) — capped
  // above that for headroom. These are local safety caps, not GSE rules.
  maxUadZipSizeMb: 100,
  maxBulkZipSizeMb: 256,
  maxUadExpandedSizeMb: 512,
  maxBulkExpandedSizeMb: 512,
  maxUadEntrySizeMb: 100,
  maxUadXmlSizeMb: 25,
  jwtSecret: process.env.JWT_SECRET, // REQUIRED in production — generate with `openssl rand -hex 32`
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '7d',
  bcryptRounds: 12,
  // Production cookies require HTTPS.
  isProduction: process.env.NODE_ENV === 'production',
  // Where the frontend is served, used to build links sent in emails (e.g.
  // password reset). Update this to your real frontend origin before deploy.
  frontendUrl: process.env.FRONTEND_URL || 'http://localhost:5173',
  resendApiKey: process.env.RESEND_API_KEY,
  authEmailFrom: process.env.AUTH_EMAIL_FROM,
  // Individual plan usage-based billing (see routes/billing.js). REQUIRED
  // once that router is actually used — no default/fallback, same as
  // jwtSecret above, since a missing secret key must fail loudly, not
  // silently run unauthenticated Stripe calls.
  stripeSecretKey: process.env.STRIPE_SECRET_KEY,
  // Signing secret for verifying POST /api/billing/webhook came from Stripe,
  // not an unauthenticated caller pretending a payment succeeded — see
  // https://stripe.com/docs/webhooks/signatures. Distinct from stripeSecretKey.
  stripeWebhookSecret: process.env.STRIPE_WEBHOOK_SECRET,
  // Stripe Price ids (created in the Stripe Dashboard, not by this app) for
  // the $19/mo Individual subscription and the one-time credit pack.
  stripeIndividualPriceId: process.env.STRIPE_INDIVIDUAL_PRICE_ID,
  stripeCreditPackPriceId: process.env.STRIPE_CREDIT_PACK_PRICE_ID,
};
