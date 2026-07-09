/* ============================================================================
 * backend/validation/compare.js
 *
 * Automated field-mapping accuracy audit. For each PDF in fixtures/ with a
 * matching JSON already in output/ (produced by run.js), sends BOTH the PDF
 * and the extracted JSON to Claude in a single API call and asks it to
 * report field-level mismatches.
 *
 * PII SAFETY: this happens as a direct, stateless server->Anthropic API call
 * (identical exposure profile to the app's normal production extraction) —
 * NOT a chat-transcript read. The audit prompt explicitly instructs the
 * model to never echo the borrower's name or full narrative text in its
 * output, only generic field-level correctness, so results stay safe to
 * summarize back in conversation. Audit files themselves still land in the
 * gitignored output/ folder, same as everything else in this harness.
 *
 * Usage:
 *   node validation/compare.js
 * ============================================================================ */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import Anthropic from '@anthropic-ai/sdk';
import { config } from '../src/config.js';

const anthropic = new Anthropic({ apiKey: config.anthropicApiKey, timeout: 3 * 60 * 1000, maxRetries: 2 });

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixturesDir = path.join(__dirname, 'fixtures');
const outputDir = path.join(__dirname, 'output');

const AUDIT_SYSTEM_PROMPT = `You are auditing an AI extraction pipeline for a mortgage appraisal review tool. You will be given the original 1004 appraisal PDF and a JSON object that another AI extracted from it. Your job is to check the JSON against the PDF and report field-level accuracy.

CRITICAL PRIVACY RULE: Do NOT include the borrower's name, lender name, or the subject/comp street addresses in your output. Refer to properties generically as "Subject" and "Comp 1", "Comp 2", etc. This audit report may be reviewed in contexts where that PII should not appear.

Check specifically:
1. Comp count — does the JSON list the same number of comparables as the PDF (including any on addenda pages)?
2. Sale prices, net/gross adjustments, and adjusted sale price for each comp — do the numbers match?
3. Gross living area, condition, and quality ratings for subject and comps.
4. narrativeTexts fields — are they copied VERBATIM from the PDF, or summarized/paraphrased/truncated?
5. Any other field that is clearly wrong or missing when it shouldn't be.

Return ONLY a JSON object (no markdown, no backticks) with this structure:
{
  "compCountCorrect": true|false,
  "compCountNote": "e.g. PDF has 5 comps, JSON has 4",
  "salePricesAdjustmentsCorrect": true|false,
  "salePricesAdjustmentsNote": "",
  "otherFieldsCorrect": true|false,
  "otherFieldsNote": "",
  "narrativeVerbatim": true|false,
  "narrativeNote": "",
  "overallAccuracyPct": 0,
  "mismatches": [ { "field": "", "extracted": "", "shouldBe": "", "severity": "high|medium|low" } ],
  "summary": "one or two sentence plain-language summary"
}`;

fs.mkdirSync(outputDir, { recursive: true });

const jsonFiles = fs.readdirSync(outputDir).filter((f) => f.endsWith('.json') && !f.startsWith('_audit_'));

if (jsonFiles.length === 0) {
  console.log('No extracted JSON found in output/. Run validation/run.js first.');
  process.exit(0);
}

console.log(`Found ${jsonFiles.length} extracted result(s). Auditing against source PDFs...\n`);

const auditRows = [];

for (const jsonFile of jsonFiles) {
  const base = jsonFile.replace(/\.json$/, '');
  const pdfCandidates = [`${base}.pdf`, `${base}.PDF`];
  const pdfFile = pdfCandidates.find((c) => fs.existsSync(path.join(fixturesDir, c)));

  if (!pdfFile) {
    console.log(`  ${base} ... skipped (no matching PDF found)`);
    continue;
  }

  const auditOutPath = path.join(outputDir, `_audit_${base}.json`);
  if (fs.existsSync(auditOutPath)) {
    console.log(`  ${base} ... skipped (already audited)`);
    const prior = JSON.parse(fs.readFileSync(auditOutPath, 'utf8'));
    auditRows.push({ file: base, ...prior });
    continue;
  }

  process.stdout.write(`  ${base} ... `);
  const started = Date.now();
  try {
    const base64Pdf = fs.readFileSync(path.join(fixturesDir, pdfFile)).toString('base64');
    const extractedJson = fs.readFileSync(path.join(outputDir, jsonFile), 'utf8');

    const response = await anthropic.messages.create({
      model: 'claude-sonnet-4-6',
      max_tokens: 2000,
      temperature: 0,
      system: AUDIT_SYSTEM_PROMPT,
      messages: [{
        role: 'user',
        content: [
          { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: base64Pdf } },
          { type: 'text', text: `Here is the extracted JSON to audit against the PDF above:\n\n${extractedJson}` },
        ],
      }],
    });

    const text = response.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
    const clean = text.replace(/```json|```/g, '').trim();
    const audit = JSON.parse(clean);

    fs.writeFileSync(auditOutPath, JSON.stringify(audit, null, 2));
    auditRows.push({ file: base, ...audit });
    console.log(`ok — ${audit.overallAccuracyPct}% accuracy (${Date.now() - started}ms)`);
  } catch (err) {
    auditRows.push({ file: base, error: err.message });
    console.log(`FAILED — ${err.message}`);
  }
}

// ── Aggregate report ────────────────────────────────────────
const ok = auditRows.filter((r) => !r.error);
const avgAccuracy = ok.length > 0
  ? Math.round(ok.reduce((s, r) => s + (r.overallAccuracyPct || 0), 0) / ok.length)
  : 0;

const lines = [];
lines.push('# Field-Mapping Accuracy Audit');
lines.push('');
lines.push(`Run at: ${new Date().toISOString()}`);
lines.push(`Files audited: ${ok.length} / ${auditRows.length}`);
lines.push(`Average accuracy: ${avgAccuracy}%`);
lines.push(`Comp count wrong: ${ok.filter((r) => !r.compCountCorrect).length}`);
lines.push(`Sale price/adjustment errors: ${ok.filter((r) => !r.salePricesAdjustmentsCorrect).length}`);
lines.push(`Narrative not verbatim: ${ok.filter((r) => !r.narrativeVerbatim).length}`);
lines.push('');
lines.push('| File | Accuracy | Comp Count OK | Prices/Adj OK | Narrative Verbatim | Summary |');
lines.push('|---|---|---|---|---|---|');
for (const r of auditRows) {
  if (r.error) {
    lines.push(`| ${r.file} | — | — | — | — | **AUDIT FAILED**: ${r.error} |`);
  } else {
    lines.push(`| ${r.file} | ${r.overallAccuracyPct}% | ${r.compCountCorrect ? '✅' : '❌'} | ${r.salePricesAdjustmentsCorrect ? '✅' : '❌'} | ${r.narrativeVerbatim ? '✅' : '❌'} | ${r.summary || ''} |`);
  }
}
lines.push('');
lines.push('## Field-level mismatches (high/medium severity)');
for (const r of auditRows) {
  const sig = (r.mismatches || []).filter((m) => m.severity === 'high' || m.severity === 'medium');
  if (sig.length > 0) {
    lines.push(`\n### ${r.file}`);
    for (const m of sig) {
      lines.push(`- **${m.field}** (${m.severity}): extracted "${m.extracted}", should be "${m.shouldBe}"`);
    }
  }
}

fs.writeFileSync(path.join(outputDir, '_accuracy_summary.md'), lines.join('\n'));
console.log(`\nDone. Average accuracy: ${avgAccuracy}%`);
console.log(`Report written to ${path.join(outputDir, '_accuracy_summary.md')}`);
