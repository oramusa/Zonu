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

let browserPromise = null;

function getBrowser() {
  if (!browserPromise) {
    browserPromise = puppeteer.launch({
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox'], // standard flags for running Chrome in a server/container environment
    });
    // If launch itself fails, clear the cached promise so the next call
    // retries instead of permanently caching a rejected launch.
    browserPromise.catch(() => { browserPromise = null; });
  }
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
    return Buffer.from(pdfBytes);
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
