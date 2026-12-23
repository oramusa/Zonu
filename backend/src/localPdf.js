import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const run = promisify(execFile);
const cli = fileURLToPath(new URL('../local_pdf/cli.py', import.meta.url));
export async function extractLocalPdf(base64Pdf) {
  const buffer = Buffer.from(base64Pdf, 'base64');
  if (buffer.length > 15 * 1024 * 1024 || buffer.subarray(0,5).toString() !== '%PDF-') throw new Error('Invalid local PDF input.');
  const dir = await mkdtemp(join(tmpdir(), 'local-appraisal-'));
  try {
    const file = join(dir, 'source.pdf');
    await writeFile(file, buffer, { mode: 0o600 });
    let output;
    try {
      output = await run(process.env.LOCAL_PDF_PYTHON || 'python3', [cli, file], { timeout: 60000, maxBuffer: 4 * 1024 * 1024, env: { PATH: process.env.PATH || '/usr/bin:/bin', PYTHONNOUSERSITE: '1', PYTHONDONTWRITEBYTECODE: '1' } });
    } catch {
      throw new Error('Local PDF extraction failed or exceeded processing limits. No hosted AI was used.');
    }
    const raw = JSON.parse(output.stdout);
    if (raw.score !== null || raw.providerCalls !== 0 || !Array.isArray(raw.comparables) || !Array.isArray(raw.issues)) throw new Error('Invalid local extraction result.');
    const value = e => e?.status === 'extracted' ? e.value : null;
    return {
      subject: {}, marketConditions: {}, appraiser: {},
      siteAndImprovements: { grossLivingArea: value(raw.subjectGla) },
      salesComparison: { appraisedValue: value(raw.appraisedValue), comps: raw.comparables.map(c => ({
        compNumber: c.number, page: c.numberEvidence?.page,
        ...Object.fromEntries(Object.entries(c.fields).map(([k,e]) => [k,value(e)]))
      })) },
      narrativeTexts: {}, flags: [], qualityScore: null,
      recommendation: 'review', qualitySummary: 'Local extraction is preliminary; full source review required. No risk score was produced.',
      biasAnalysis: { riskLevel: 'unknown', findings: [], summary: 'Narrative extraction is not validated; Fair Housing review not performed.' },
      extractionAudit: { method: 'local-pdfplumber', providerCalls: 0, status: raw.status, evidence: raw },
      _scoreDetail: { score: null, recommendation: 'review', flags: [] }
    };
  } finally { await rm(dir, { recursive: true, force: true }); }
}
