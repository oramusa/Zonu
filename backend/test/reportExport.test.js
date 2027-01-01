/* ============================================================================
 * backend/test/reportExport.test.js
 *
 * Regression tests for renderAnalysisPdf/closeBrowser (reportExport.js).
 *
 * MOCKING DECISION: Puppeteer is never mocked anywhere else in this suite
 * (confirmed — no other test file references it), and there's no mocking
 * library installed (no sinon/jest — this backend only has Node's built-in
 * `node:test`). Rather than launching a real headless Chrome per test (slow,
 * resource-heavy, and would make the timeout tests actually take ~20s each),
 * this uses a small test-only seam already added to reportExport.js —
 * __setBrowserForTesting(browser) — to substitute a fake browser/page object.
 * getBrowser() inside reportExport.js then returns the fake instead of
 * calling puppeteer.launch(), so renderAnalysisPdf/closeBrowser run their
 * real logic (page lifecycle, error propagation, Buffer conversion) against
 * fully-controlled fake Puppeteer objects.
 *
 * Run: node --test  (from backend/)
 * ============================================================================ */

import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { renderAnalysisPdf, closeBrowser, __setBrowserForTesting, EmptyPdfError } from '../src/reportExport.js';

// A real report is well above the 5KB threshold (see reportExport.js's
// MIN_PLAUSIBLE_PDF_BYTES comment) — this pads a real "%PDF" magic-byte
// prefix out past that so tests exercising the normal success path don't
// accidentally trip the new empty-PDF check.
function makePlausiblySizedPdfBytes() {
  const prefix = [37, 80, 68, 70]; // "%PDF"
  return new Uint8Array(prefix.concat(new Array(6000).fill(0)));
}

function makeFakePage(overrides = {}) {
  const calls = { goto: 0, ready: 0, pdf: 0, close: 0 };
  const page = {
    goto: async (...args) => { calls.goto++; return overrides.goto ? overrides.goto(...args) : undefined; },
    waitForSelector: async (...args) => {
      calls.ready++;
      return overrides.waitForSelector ? overrides.waitForSelector(...args) : { evaluate: async () => 'ready' };
    },
    pdf: async (...args) => { calls.pdf++; return overrides.pdf ? overrides.pdf(...args) : makePlausiblySizedPdfBytes(); },
    close: async () => { calls.close++; },
  };
  page.__calls = calls;
  return page;
}

function makeFakeBrowser(page, closeOverride) {
  const calls = { close: 0 };
  return {
    // Real Puppeteer's Browser exposes `.connected` — getBrowser() (2026-07-27
    // liveness-check fix) checks this before reusing a cached browser, so
    // the fake must have it too or every test would silently fall through to
    // launching a REAL Chrome instance instead of using this mock.
    connected: true,
    newPage: async () => page,
    close: async () => { calls.close++; if (closeOverride) return closeOverride(); },
    __calls: calls,
  };
}

// Always start each test from a clean, unlaunched state — otherwise a prior
// test's fake browser (or a real one, if something else in the suite ever
// launches one) would leak into the next test via the module-level cache.
beforeEach(() => {
  __setBrowserForTesting(null);
});

describe('renderAnalysisPdf', () => {
  test('returns a real Node Buffer, not a raw Uint8Array — regression test for the already-fixed page.pdf() serialization bug', () => {
    // page.pdf() genuinely returns a Uint8Array in real Puppeteer (confirmed
    // in CLAUDE.md's report-generation history) — Express's res.send() only
    // special-cases true Buffers as binary, silently JSON-serializing a bare
    // Uint8Array instead. This is exactly the kind of fix that regresses
    // silently if a Puppeteer upgrade changes the return shape again.
    return (async () => {
      // Padded well past MIN_PLAUSIBLE_PDF_BYTES (see reportExport.js) so
      // this test exercises the Buffer-conversion behavior specifically,
      // not the separate empty-PDF threshold check covered below.
      const fakePage = makeFakePage({ pdf: async () => makePlausiblySizedPdfBytes() });
      __setBrowserForTesting(makeFakeBrowser(fakePage));

      const result = await renderAnalysisPdf('analysis-1', 'fake-token');

      assert.ok(Buffer.isBuffer(result), 'result must be a real Buffer');
      assert.deepEqual([...result.subarray(0, 4)], [37, 80, 68, 70]); // "%PDF" magic bytes preserved
    })();
  });

  test('navigates to the print route with the analysisId and token embedded in the URL', async () => {
    let capturedUrl = null;
    const fakePage = makeFakePage({ goto: async (url) => { capturedUrl = url; } });
    __setBrowserForTesting(makeFakeBrowser(fakePage));

    await renderAnalysisPdf('analysis-42', 'my-print-token');

    assert.match(capturedUrl, /\/report\/analysis-42\/print\?token=my-print-token/);
  });

  test('page.close() is always called, even when page.goto rejects — no page/tab leak on error', async () => {
    const fakePage = makeFakePage({ goto: async () => { throw new Error('navigation failed'); } });
    __setBrowserForTesting(makeFakeBrowser(fakePage));

    await assert.rejects(() => renderAnalysisPdf('analysis-1', 'token'), /navigation failed/);
    assert.equal(fakePage.__calls.close, 1);
  });

  test('page.close() is always called, even when page.pdf rejects', async () => {
    const fakePage = makeFakePage({ pdf: async () => { throw new Error('pdf generation failed'); } });
    __setBrowserForTesting(makeFakeBrowser(fakePage));

    await assert.rejects(() => renderAnalysisPdf('analysis-1', 'token'), /pdf generation failed/);
    assert.equal(fakePage.__calls.close, 1);
  });

  // Simulates the real-world case this is meant to guard against: Puppeteer's
  // own internal PAGE_GOTO_TIMEOUT_MS/PDF_GENERATION_TIMEOUT_MS elapsing
  // produces a rejected promise (Puppeteer's TimeoutError), not a hang — a
  // fast rejecting mock is a faithful stand-in for that, without an actual
  // 20s wait in the test suite.
  test('a Puppeteer-style timeout rejection surfaces as a real rejected promise, not a hang or a swallowed error', async () => {
    const fakePage = makeFakePage({ goto: async () => { throw new Error('Navigation timeout of 20000 ms exceeded'); } });
    __setBrowserForTesting(makeFakeBrowser(fakePage));

    await assert.rejects(
      () => renderAnalysisPdf('analysis-1', 'token'),
      /Navigation timeout/
    );
  });

  test('an error page is rejected before PDF generation regardless of its size', async () => {
    const page = makeFakePage({ waitForSelector: async () => ({ evaluate: async () => 'error' }) });
    __setBrowserForTesting(makeFakeBrowser(page));
    await assert.rejects(() => renderAnalysisPdf('analysis-1', 'token'), EmptyPdfError);
    assert.equal(page.__calls.pdf, 0);
    assert.equal(page.__calls.close, 1);
  });

  test('a report that never reaches a terminal state times out without printing', async () => {
    const page = makeFakePage({ waitForSelector: async () => { throw new Error('Readiness timeout'); } });
    __setBrowserForTesting(makeFakeBrowser(page));
    await assert.rejects(() => renderAnalysisPdf('analysis-1', 'token'), /Readiness timeout/);
    assert.equal(page.__calls.pdf, 0);
    assert.equal(page.__calls.close, 1);
  });

  describe('empty-PDF defense-in-depth check (2026-07-27)', () => {
    // Simulates directly rather than only relying on live reproduction
    // (per the task's own suggestion) — deterministic, no real Chrome
    // needed, and pins the exact real-world number from the bug this
    // guards against: a genuinely blank/crashed render produced exactly
    // 1,114 bytes.
    test('a suspiciously small PDF (matching the real blank-render bug size) throws EmptyPdfError, not a silently-served broken file', async () => {
      const fakePage = makeFakePage({ pdf: async () => new Uint8Array(1114) });
      __setBrowserForTesting(makeFakeBrowser(fakePage));

      await assert.rejects(
        () => renderAnalysisPdf('analysis-1', 'token'),
        (err) => {
          assert.ok(err instanceof EmptyPdfError);
          assert.match(err.message, /1114 bytes/);
          assert.match(err.message, /may have failed to render correctly/);
          return true;
        }
      );
    });

    test('page.close() still runs even when the empty-PDF check throws — no page leak on this error path either', async () => {
      const fakePage = makeFakePage({ pdf: async () => new Uint8Array(100) });
      __setBrowserForTesting(makeFakeBrowser(fakePage));

      await assert.rejects(() => renderAnalysisPdf('analysis-1', 'token'), EmptyPdfError);
      assert.equal(fakePage.__calls.close, 1);
    });

    test('a real-sized PDF (matching the actual MH2 export byte count from the bug) passes through unaffected', async () => {
      // 662,627 — the real byte count from the actual fixed MH2 export,
      // confirmed live earlier today. Comfortably above the 5KB threshold.
      const fakePage = makeFakePage({ pdf: async () => new Uint8Array(662627) });
      __setBrowserForTesting(makeFakeBrowser(fakePage));

      const result = await renderAnalysisPdf('analysis-1', 'token');
      assert.ok(Buffer.isBuffer(result));
      assert.equal(result.length, 662627);
    });

    test('a buffer exactly at the threshold boundary is accepted (only strictly-below throws)', async () => {
      const fakePage = makeFakePage({ pdf: async () => new Uint8Array(5 * 1024) });
      __setBrowserForTesting(makeFakeBrowser(fakePage));

      const result = await renderAnalysisPdf('analysis-1', 'token');
      assert.ok(Buffer.isBuffer(result));
    });

    test('one byte below the threshold throws', async () => {
      const fakePage = makeFakePage({ pdf: async () => new Uint8Array(5 * 1024 - 1) });
      __setBrowserForTesting(makeFakeBrowser(fakePage));

      await assert.rejects(() => renderAnalysisPdf('analysis-1', 'token'), EmptyPdfError);
    });
  });
});

describe('closeBrowser', () => {
  test('does not throw when called before any browser was ever launched', async () => {
    __setBrowserForTesting(null); // explicit — browserPromise === null
    await assert.doesNotReject(() => closeBrowser());
  });

  test('actually closes a launched (fake) browser', async () => {
    const fakePage = makeFakePage();
    const fakeBrowser = makeFakeBrowser(fakePage);
    __setBrowserForTesting(fakeBrowser);

    await closeBrowser();

    assert.equal(fakeBrowser.__calls.close, 1);
  });

  test('is safe to call twice in a row — second call is a no-op, not a double-close error', async () => {
    const fakeBrowser = makeFakeBrowser(makeFakePage());
    __setBrowserForTesting(fakeBrowser);

    await closeBrowser();
    await assert.doesNotReject(() => closeBrowser());
    // Only the first call should have actually invoked browser.close() —
    // the second call sees browserPromise already reset to null.
    assert.equal(fakeBrowser.__calls.close, 1);
  });
});
