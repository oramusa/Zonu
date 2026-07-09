/* ============================================================================
 * backend/validation/run.js
 *
 * Manual field-mapping validation harness. Run against a local, gitignored
 * folder of real 1004 PDFs (backend/validation/fixtures/) to spot-check the
 * AI extraction + deterministic scoring against the source documents.
 *
 * Usage:
 *   node validation/run.js
 *
 * For each PDF in fixtures/, writes output/<name>.json with the full
 * extracted + scored result, and a summary report at output/_summary.md
 * with quick stats to triage which files need the closest review.
 *
 * Never commit fixtures/ or output/ — both are gitignored because real
 * appraisal PDFs and their extracted output contain PII (borrower name,
 * lender, subject/comp addresses).
 * ============================================================================ */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { analyzeAppraisalPdf } from '../src/aiAnalysis.js';
import { computeScore } from '../src/scoring.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.join(__dirname, 'fixtures');
const outputDir = path.join(__dirname, 'output');

fs.mkdirSync(outputDir, { recursive: true });

const files = fs.readdirSync(fixturesDir).filter((f) => f.toLowerCase().endsWith('.pdf'));

if (files.length === 0) {
  console.log(`No PDFs found in ${fixturesDir}. Drop your sample 1004 PDFs there and re-run.`);
  process.exit(0);
}

console.log(`Found ${files.length} PDF(s). Running extraction + scoring...\n`);

const summaryRows = [];

for (const file of files) {
  const label = file;
  const outPathCheck = path.join(outputDir, file.replace(/\.pdf$/i, '.json'));

  if (fs.existsSync(outPathCheck)) {
    // Already succeeded in a prior run — skip to avoid re-spending API credits.
    const prior = JSON.parse(fs.readFileSync(outPathCheck, 'utf8'));
    const comps = (prior.salesComparison && prior.salesComparison.comps) || [];
    const fhCount = (prior._scoreDetail && prior._scoreDetail.fairHousingFlags || []).length;
    const structFlags = prior.flags || [];
    summaryRows.push({
      file: label,
      ok: true,
      ms: 0,
      compCount: comps.length,
      score: prior.qualityScore,
      recommendation: prior.recommendation,
      structFlagCount: structFlags.length,
      fhFlagCount: fhCount,
      missingAppraisedValue: !(prior.salesComparison && prior.salesComparison.appraisedValue),
      skipped: true,
    });
    console.log(`  ${label} ... skipped (already succeeded)`);
    continue;
  }

  process.stdout.write(`  ${label} ... `);
  const started = Date.now();
  try {
    const base64Pdf = fs.readFileSync(path.join(fixturesDir, file)).toString('base64');
    const parsed = await analyzeAppraisalPdf(base64Pdf);
    const scoreDetail = computeScore(parsed);
    parsed.qualityScore = scoreDetail.score;
    parsed.recommendation = scoreDetail.recommendation;
    parsed._scoreDetail = scoreDetail;

    const outPath = path.join(outputDir, file.replace(/\.pdf$/i, '.json'));
    fs.writeFileSync(outPath, JSON.stringify(parsed, null, 2));

    const comps = (parsed.salesComparison && parsed.salesComparison.comps) || [];
    const fhCount = (scoreDetail.fairHousingFlags || []).length;
    const structFlags = parsed.flags || [];

    summaryRows.push({
      file: label,
      ok: true,
      ms: Date.now() - started,
      compCount: comps.length,
      score: scoreDetail.score,
      recommendation: scoreDetail.recommendation,
      structFlagCount: structFlags.length,
      fhFlagCount: fhCount,
      missingAppraisedValue: !(parsed.salesComparison && parsed.salesComparison.appraisedValue),
    });

    console.log(`ok — ${comps.length} comps, score ${scoreDetail.score}, ${structFlags.length} flags, ${fhCount} FH flags (${Date.now() - started}ms)`);
  } catch (err) {
    summaryRows.push({ file: label, ok: false, ms: Date.now() - started, error: err.message });
    console.log(`FAILED — ${err.message}`);
  }
}

// ── Summary report ──────────────────────────────────────────
const lines = [];
lines.push('# Validation Run Summary');
lines.push('');
lines.push(`Run at: ${new Date().toISOString()}`);
lines.push(`Files processed: ${files.length}`);
lines.push(`Succeeded: ${summaryRows.filter((r) => r.ok).length}`);
lines.push(`Failed: ${summaryRows.filter((r) => !r.ok).length}`);
lines.push('');
lines.push('| File | Status | Comps | Score | Rec | Struct Flags | FH Flags | Missing Value | Notes |');
lines.push('|---|---|---|---|---|---|---|---|---|');
for (const r of summaryRows) {
  if (r.ok) {
    const flag = r.compCount === 0 ? '⚠️ 0 comps' : (r.missingAppraisedValue ? '⚠️ no appraised value' : '');
    lines.push(`| ${r.file} | ok | ${r.compCount} | ${r.score} | ${r.recommendation} | ${r.structFlagCount} | ${r.fhFlagCount} | ${r.missingAppraisedValue ? 'yes' : 'no'} | ${flag} |`);
  } else {
    lines.push(`| ${r.file} | **FAILED** | — | — | — | — | — | — | ${r.error} |`);
  }
}
lines.push('');
lines.push('## How to review');
lines.push('For each row, open the source PDF in fixtures/ side-by-side with the');
lines.push('matching JSON in output/. Check especially: comp count matches the form,');
lines.push('sale prices/adjustments match, narrativeTexts is verbatim (not summarized),');
lines.push('and any "0 comps" or "missing appraised value" rows above — those likely');
lines.push('indicate a parsing failure worth investigating first.');

fs.writeFileSync(path.join(outputDir, '_summary.md'), lines.join('\n'));

console.log(`\nDone. Summary written to ${path.join(outputDir, '_summary.md')}`);
console.log(`Per-file JSON written to ${outputDir}/`);
