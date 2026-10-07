import express from 'express';
import cors from 'cors';
import { config } from './config.js';
import { authRouter } from './routes/auth.js';
import { analyzeRouter } from './routes/analyze.js';
import { historyRouter } from './routes/history.js';
import { connectionsRouter } from './routes/connections.js';
import { teamsRouter } from './routes/teams.js';
import { bulkRouter } from './routes/bulk.js';
import { accountRouter } from './routes/account.js';
import { reportRouter } from './routes/report.js';
import { uadRouter } from './routes/uad.js';
import { billingRouter, billingWebhookRouter } from './routes/billing.js';
import { closeBrowser } from './reportExport.js';
import { errorHandler } from './middleware/errorHandler.js';
import { requireTrustedOrigin } from './sessionCookie.js';

const app = express();
app.use(cors({ origin: new URL(config.frontendUrl).origin, credentials: true }));
app.use('/api', requireTrustedOrigin);

// billingWebhookRouter's POST /api/billing/webhook MUST be mounted here,
// BEFORE app.use(express.json()) below — Stripe's signature verification
// (stripe.webhooks.constructEvent in billing.js) needs the raw, unparsed
// request body. Once express.json() runs for a request, the body is
// already consumed/parsed into an object and the raw bytes needed for
// signature verification are gone. express.raw() is applied INSIDE
// billing.js as route-level middleware on that one specific route (not
// here as a blanket app.use('/api', ...) middleware) — applying it at the
// '/api' prefix level here would consume the raw body stream for every
// /api/* request, breaking express.json() below for every other route.
app.use('/api', billingWebhookRouter);

app.use(express.json());

// reportRouter and authRouter must be mounted BEFORE any router that applies
// a blanket `.use(requireAuth)` with no path prefix — that middleware runs
// for EVERY request passed into that router (since each router is mounted
// at bare '/api', not e.g. '/api/history'), not just requests matching one
// of its own routes. Mounted later, an unauthenticated request to
// /api/report/... would get rejected by e.g. analyzeRouter's requireAuth
// before ever reaching reportRouter's own (intentionally different) auth.
app.use('/api', authRouter);        // public: /api/auth/signup, /api/auth/login
app.use('/api', reportRouter);      // NOT behind requireAuth — see report.js for why
app.use('/api', analyzeRouter);     // protected by requireAuth inside the router
app.use('/api', historyRouter);     // protected by requireAuth inside the router
app.use('/api', connectionsRouter); // protected by requireAuth inside the router
app.use('/api', teamsRouter);       // protected by requireAuth inside the router
app.use('/api', bulkRouter);        // protected by requireAuth inside the router
app.use('/api', accountRouter);     // protected by requireAuth inside the router
app.use('/api', uadRouter);         // protected by requireAuth inside the router
app.use('/api', billingRouter);     // protected by requireAuth inside the router

app.get('/health', (req, res) => res.json({ ok: true }));

// Must be mounted after every route/router above — Express only invokes
// error-handling middleware (4-arg signature) for errors passed via next(err)
// or thrown in an async handler, and only matches ones registered after the
// route that threw.
app.use(errorHandler);

const server = app.listen(config.port, () => {
  console.log(`CompCheck API listening on port ${config.port}`);
});

// Close the shared Puppeteer browser (reportExport.js) on shutdown, so a
// restart/redeploy doesn't leave an orphaned Chrome process running.
async function shutdown() {
  await closeBrowser();
  server.close(() => process.exit(0));
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);