import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { evaluateLocalComparableFields } from './localPdfRisk.js';
import { evaluateLocalConsistency } from './localConsistencyRisk.js';
import { summarizeLocalPdfSourceCoverage } from './uploadResultUsability.js';
const run = promisify(execFile);
const cli = fileURLToPath(new URL('../local_pdf/cli.py', import.meta.url));
export async function extractLocalPdf(base64Pdf, thresholds = {}) {
  const buffer = Buffer.from(base64Pdf, 'base64');
  if (buffer.length > 15 * 1024 * 1024 || buffer.subarray(0,5).toString() !== '%PDF-') throw new Error('Invalid local PDF input.');
  let output;
  try {
    // Pipe the already size-checked report directly into the local parser.
    // A hard worker kill can no longer leave an original PDF in a temp file.
    const pending = run(process.env.LOCAL_PDF_PYTHON || 'python3', [cli, '--stdin'], { timeout: 60000, maxBuffer: 4 * 1024 * 1024, env: { PATH: process.env.PATH || '/usr/bin:/bin', PYTHONNOUSERSITE: '1', PYTHONDONTWRITEBYTECODE: '1' } });
    let inputError = false;
    pending.child.stdin.on('error', () => { inputError = true; });
    pending.child.stdin.end(buffer);
    output = await pending;
    if (inputError) throw new Error('Parser input pipe failed.');
  } catch {
    throw new Error('Local PDF extraction failed or exceeded processing limits. No hosted AI was used.');
  }
  return mapLocalPdfResult(JSON.parse(output.stdout), thresholds);
}

export function mapLocalPdfResult(raw, thresholds = {}) {
  if (raw.score !== null || raw.providerCalls !== 0 || !Array.isArray(raw.comparables) || !Array.isArray(raw.issues)) throw new Error('Invalid local extraction result.');
  const value = e => e?.status === 'extracted' ? e.value : null;
  const netPercent = c => {
    const sale = value(c.fields.salePrice);
    const net = value(c.fields.netAdjustment);
    if (sale == null || net == null || !Number.isFinite(Number(sale)) ||
        !Number.isFinite(Number(net)) || Number(sale) <= 0) return null;
    return (Number(net) / Number(sale) * 100).toFixed(1);
  };
  const physical = (e, page) => Number.isInteger(e?.page) && e.page > 0 &&
    (page == null || e.page === page) && Array.isArray(e.bbox) && e.bbox.length === 4 &&
    e.bbox.every(Number.isFinite) && e.bbox[0] >= 0 && e.bbox[1] >= 0 &&
    e.bbox[2] > e.bbox[0] && e.bbox[3] > e.bbox[1];
  const legacyText = (e, page) => e?.status === 'ambiguous' && e.value === null &&
    physical(e, page) && typeof e.legacyReportedText === 'string' &&
    e.legacyReportedText === e.raw && e.raw.trim() ? e.raw : null;
  const descriptions = (d, page) => {
    const v = k => value(d?.[k]);
    // Text is for source review only: normalized numeric/rating evidence
    // remains ambiguous and cannot satisfy local risk verification.
    const display = k => v(k) ?? legacyText(d?.[k], page);
    return {
      address: v('address'), proximity: v('proximity'),
      dataSource: v('dataSource'), verificationSource: v('verificationSource'),
      saleOrFinancingConcessions: [display('financing'), v('concessions')].filter(x => x != null).join(' / ') || null,
      dateOfSale: v('saleDate'), location: v('location'),
      leasehold: v('leasehold'), site: display('site'), view: v('view'),
      designStyle: v('design'), qualityOfConstruction: display('quality'), condition: display('condition'),
      actualAge: display('actualAge'), roomCountTotal: v('totalRooms'),
      aboveGradeBedrooms: v('bedrooms'), aboveGradeBaths: v('bathrooms'),
      basementFinished: display('basement'), roomsBelowGrade: v('roomsBelowGrade'),
      functionalUtility: v('functionalUtility'), heatingCooling: v('heatingCooling'),
      energyEfficientItems: v('energyEfficientItems'), garageCarport: v('garageCarport'),
      porchPatioDeck: v('porchPatioDeck'),
      otherFeatures: ['amenities1','amenities2','poolSpa'].map(v).filter(x => x != null).join(' / ') || null
    };
  };
  const subjectEvidence = {};
  for (const d of raw.subjectDescriptionEvidence || []) {
    for (const [k,e] of Object.entries(d)) {
      if (!(k in subjectEvidence)) subjectEvidence[k] = e;
      else if (value(subjectEvidence[k]) !== value(e) || legacyText(subjectEvidence[k]) !== legacyText(e)) subjectEvidence[k] = {status:'ambiguous'};
    }
  }
  const timeAdjustment = c => {
    const page = c.numberEvidence?.page;
    if (!physical(c.numberEvidence, page) || value(c.numberEvidence) !== c.number) return null;
    const rows = (c.adjustments || []).filter(e => /^Date of Sale\/Time$/i.test(e.label || ''));
    const e = rows[0];
    return rows.length === 1 && physical(e, page) && e.status === 'extracted' &&
      /^-?\d+(?:\.\d{1,2})?$/.test(String(e.value)) ? e.value : null;
  };
  const sv = {...descriptions(subjectEvidence), grossLivingArea: value(raw.subjectGla)};
  const result = {
    subject: { propertyAddress: sv.address, address: sv.address, propertyRights: sv.leasehold }, marketConditions: {}, appraiser: {},
    siteAndImprovements: { grossLivingArea: sv.grossLivingArea, lotSize: sv.site, quality: sv.qualityOfConstruction, condition: sv.condition, roomCountTotal: sv.roomCountTotal, bedrooms: sv.aboveGradeBedrooms, bathrooms: sv.aboveGradeBaths, basement: sv.basementFinished, roomsBelowGrade: sv.roomsBelowGrade, functionalUtility: sv.functionalUtility, heatingCooling: sv.heatingCooling, energyEfficientItems: sv.energyEfficientItems, garage: sv.garageCarport, porchPatioDeck: sv.porchPatioDeck, otherFeatures: sv.otherFeatures },
    salesComparison: { appraisedValue: value(raw.appraisedValue), comps: raw.comparables.map(c => ({
      compNumber: c.number, page: c.numberEvidence?.page,
      ...descriptions(c.descriptions, c.numberEvidence?.page),
      timeAdjustment: timeAdjustment(c),
      grossAdjustmentPct: value(c.grossAdjustmentPercent),
      netAdjustmentPct: netPercent(c),
      netAdjustmentPctSource: 'calculated from extracted sale price and net adjustment',
      ...Object.fromEntries(Object.entries(c.fields).map(([k,e]) => [k,value(e)]))
    })) },
    narrativeTexts: {}, flags: [], qualityScore: null,
    recommendation: 'review', qualitySummary: 'Local extraction is preliminary; full source review required. No risk score was produced.',
    biasAnalysis: { riskLevel: 'unknown', findings: [], summary: 'Narrative extraction is not validated; Fair Housing review not performed.' },
    extractionAudit: { method: 'local-pdfplumber', providerCalls: 0, status: raw.status, evidence: raw },
    _scoreDetail: { score: null, recommendation: 'review', flags: [], subjectValues: sv, compScores: [] }
  };
  result._scoreDetail = evaluateLocalComparableFields(result, thresholds);
  result.flags = result._scoreDetail.flags;
  // Keep subject consistency findings separate from comparable scoring flags.
  result.extractionAudit.consistencyReview = evaluateLocalConsistency(raw);
  result.extractionAudit.sourceCoverage = summarizeLocalPdfSourceCoverage(result);
  return result;
}
