/* ============================================================================
 * backend/src/reportExport.js
 *
 * PDF report export via Puppeteer (headless Chrome). Puppeteer navigates to
 * a real page in the running frontend app (frontend/src/ReportPrint.jsx, at
 * /report/:id/print) and prints it — this reuses the live app's actual
 * JSX/CSS instead of hand-building a second report template in a PDF
 * drawing API, and keeps the exported PDF visually in sync with the app as
 * it evolves. See CLAUDE.md's report-generation decision (2026-07-08) for
 * the pdfkit-vs-Puppeteer reasoning.
 *
 * SHARED BROWSER INSTANCE: a full Chrome process is expensive (~100-300MB+
 * RAM) to spin up. Since export is a synchronous Express route (no BullMQ
 * worker — see CLAUDE.md), launching a fresh browser per request would be
 * wasteful and slow. One browser is launched lazily on first use and reused
 * for the life of the process; each request gets its own page (tab) within
 * it, closed when done.
 *
 * EXPLICIT TIMEOUTS: the Anthropic client in aiAnalysis.js originally had no
 * explicit timeout, which let a single flaky request silently tie up a queue
 * worker slot for a long time — fixed there with an explicit 3-minute
 * timeout. Puppeteer navigation/rendering gets the same treatment here, so a
 * stuck render can't hang an Express request indefinitely.
 * ============================================================================ */
import puppeteer from 'puppeteer';
import { config } from './config.js';

const PAGE_GOTO_TIMEOUT_MS = 20 * 1000;  // report pages are small, static, same-origin — 20s is generous
const PDF_GENERATION_TIMEOUT_MS = 20 * 1000;

// Thrown by renderAnalysisPdf when the generated PDF is suspiciously small
// to be a real report — typed specifically (same convention as
// InsufficientUploadCapacityError in db.js) so this is a distinguishable
// failure mode, not a generic Error, if a caller ever wants to branch on it.
export class EmptyPdfError extends Error {
  constructor(message) {
    super(message);
    this.name = 'EmptyPdfError';
  }
}

// Minimum plausible size for a real, fully-rendered report PDF. Anchored to
// real numbers from the 2026-07-27 blank-PDF bug: a genuinely blank/crashed
// render (React error boundary's own fallback text, or — before that existed
// — a fully unmounted <div id="root">) produced exactly 1,114 bytes; a real
// multi-page report with actual content produced 662,627 bytes. 5KB sits
// ~4.5x above the observed blank size (comfortable margin against any
// near-empty render) while still ~129x below a real report (no risk of
// false-positiving on a legitimately sparse one-page report, which would
// still carry real embedded font/styling data well into five figures of
// bytes as a PDF).
const MIN_PLAUSIBLE_PDF_BYTES = 5 * 1024;

let browserPromise = null;

// Test-only seam — lets backend/test/reportExport.test.js substitute a fake
// browser (no real Chrome launch) so renderAnalysisPdf/closeBrowser are unit-
// testable. Not used by any production code path (server.js/history.js never
// call this). Pass null/omit to reset to the unlaunched state.
export function __setBrowserForTesting(browser) {
  browserPromise = browser ? Promise.resolve(browser) : null;
}

// Real bug found 2026-07-27: the only self-healing here used to be for
// launch() itself REJECTING (the .catch() below). If the browser launched
// successfully and its underlying Chrome process later crashed/disconnected
// (OOM, killed externally, etc. — confirmed live via a real
// "ConnectionClosedError: Connection closed" from browser.newPage()),
// browserPromise stayed a RESOLVED promise pointing at a now-dead Browser
// object. Every subsequent PDF export call reused that same dead reference
// and failed identically, forever, until the whole Node process was
// restarted — a single Chrome crash permanently broke report export for
// the rest of that server run. Now checks the cached browser's own
// `.connected` flag (real Puppeteer API, not invented) before reusing it,
// discarding and relaunching if it's gone stale — the same "don't trust a
// cached reference without a liveness check" fix as elsewhere in this app.
async function getBrowser() {
  if (browserPromise) {
    const existing = await browserPromise.catch(() => null);
    if (existing && existing.connected) return existing;
    browserPromise = null;
  }
  browserPromise = puppeteer.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox'], // standard flags for running Chrome in a server/container environment
  });
  // If launch itself fails, clear the cached promise so the next call
  // retries instead of permanently caching a rejected launch.
  browserPromise.catch(() => { browserPromise = null; });
  return browserPromise;
}

/**
 * renderAnalysisPdf — generates a PDF buffer for one analysis by navigating
 * a headless browser tab to its print-only frontend route.
 */
export async function renderAnalysisPdf(analysisId, printToken) {
  const browser = await getBrowser();
  const page = await browser.newPage();
  try {
    const url = `${config.frontendUrl}/report/${analysisId}/print?token=${encodeURIComponent(printToken)}`;
    await page.goto(url, { waitUntil: 'networkidle0', timeout: PAGE_GOTO_TIMEOUT_MS });
    // An error page may itself produce a PDF larger than the byte threshold.
    // Require the report's explicit terminal state before printing anything.
    const state = await page.waitForSelector(
      '[data-report-state="ready"], [data-report-state="error"]',
      { timeout: PAGE_GOTO_TIMEOUT_MS }
    );
    if (await state.evaluate(node => node.getAttribute('data-report-state')) !== 'ready') {
      throw new EmptyPdfError('The report could not be rendered correctly.');
    }
    const pdfBytes = await page.pdf({
      format: 'Letter',
      printBackground: true,
      margin: { top: '20px', bottom: '20px', left: '20px', right: '20px' },
      timeout: PDF_GENERATION_TIMEOUT_MS,
    });
    // page.pdf() returns a Uint8Array, not a true Node Buffer — Express's
    // res.send() only special-cases real Buffers as binary; a plain
    // Uint8Array falls through to JSON serialization (producing a body like
    // {"0":37,"1":80,...} instead of actual PDF bytes). Wrap explicitly.
    const buffer = Buffer.from(pdfBytes);

    // Defense-in-depth alongside ReportPrint.jsx's error boundary — that
    // boundary only catches errors that actually THROW during render, not
    // every way a page could render "successfully" but practically empty
    // (e.g. a future silent-fetch-failure state, or a section that renders
    // blank for every field with no exception at all). Deliberately not a
    // retry: a too-small PDF means something real is wrong upstream, and
    // the goal is failing visibly here too, not masking a recurring problem
    // behind a silent second attempt.
    if (buffer.length < MIN_PLAUSIBLE_PDF_BYTES) {
      throw new EmptyPdfError(
        `Generated PDF appears empty or malformed (${buffer.length} bytes, expected at least ${MIN_PLAUSIBLE_PDF_BYTES}) — the report may have failed to render correctly.`
      );
    }

    return buffer;
  } finally {
    await page.close();
  }
}

// Close the shared browser cleanly on server shutdown, so a killed/restarted
// process doesn't leave an orphaned Chrome process behind.
export async function closeBrowser() {
  if (!browserPromise) return;
  const browser = await browserPromise.catch(() => null);
  browserPromise = null;
  if (browser) await browser.close();
}
