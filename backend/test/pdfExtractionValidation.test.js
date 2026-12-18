import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validatePdfExtraction, PdfExtractionValidationError } from '../src/pdfExtractionValidation.js';
import { finalizePdfAnalysis } from '../src/pdfAnalysisResult.js';
import { analyzeAppraisalPdf, getBatchResults } from '../src/aiAnalysis.js';

// Synthetic rows: no customer PDF, names or addresses, and no document-specific repair.
function fixture() {
  return { siteAndImprovements: { grossLivingArea: '879', lotSize: '1264 sf' },
    salesComparison: { appraisedValue: '100000', comps: [
      { compNumber: 1, salePrice: '92000', site: '1392 sf', grossLivingArea: '866 sq. ft.', pricePerSqft: '$106.24', grossAdjustmentPct: '0.0%' },
      { compNumber: 2, salePrice: '110000', site: '889 sf', grossLivingArea: '1,049 sq. ft.', pricePerSqft: '104.86', grossAdjustmentPct: '11.0%' },
      { compNumber: 3, salePrice: '98000', site: '1568 sf', grossLivingArea: '1132 sq. ft.', pricePerSqft: '86.57', grossAdjustmentPct: '23.6%' },
    ] }, qualitySummary: '23.6% exceeds 25%.', flags: [{ severity: 'high', category: 'Gross Adjustment Threshold', message: '23.6% exceeds 25%.' }] };
}
function swapped() {
  const data = fixture();
  data.salesComparison.comps[0].grossLivingArea = '1392';
  data.salesComparison.comps[2].grossLivingArea = '1568';
  return data;
}

function independentSubjectSources() {
  return { siteAndImprovements: { grossLivingArea: '1000',
    heatingCooling: 'FWA/Central Air Conditioning', garage: 'Built-in garage narrative', otherFeatures: 'Appliance hood' },
  salesComparison: { appraisedValue: '240000', subjectSalePrice: '230000', subjectPricePerSqft: '230.00',
    subjectHeatingCooling: 'GFWA/No Air', subjectGarageCarport: '2gbi1dw', subjectOtherFeatures: 'None',
    comps: [{ compNumber: 1, salePrice: '230000', grossLivingArea: '1000', pricePerSqft: '230.00',
      heatingCooling: 'GFWA/No Air', garageCarport: '2gbi1dw', otherFeatures: 'None' }] } };
}

test('PDF subject grid values drive comparisons independently of appraisal and Improvements', () => {
  const data = independentSubjectSources();
  const before = structuredClone(data);
  finalizePdfAnalysis(data);
  const sv = data._scoreDetail.subjectValues;
  assert.equal(sv.salePrice, '230000');
  assert.equal(sv.pricePerSqft, '230.00');
  assert.equal(sv.adjustedValue, '240000');
  assert.equal(sv.heatingCooling, 'GFWA/No Air');
  assert.equal(sv.garageCarport, '2gbi1dw');
  assert.equal(sv.otherFeatures, 'None');
  assert.deepEqual(data.siteAndImprovements, before.siteAndImprovements);
  assert.deepEqual(data.salesComparison, before.salesComparison);
  assert.equal(data._scoreDetail.flags.length, 0);
  const note = data.flags.find(f => f.fieldKey === 'subjectHeatingCoolingConflict');
  assert.ok(note);
  assert.equal(note.points, 0);
  assert.equal(data.qualityScore, 0);
  assert.match(note.message, /Central Air Conditioning/);
  assert.match(note.message, /GFWA\/No Air/);
});

test('missing PDF grid fields never borrow appraisal, Improvements or comparable values', () => {
  const data = independentSubjectSources();
  for (const key of ['subjectSalePrice', 'subjectPricePerSqft', 'subjectHeatingCooling', 'subjectGarageCarport', 'subjectOtherFeatures']) delete data.salesComparison[key];
  finalizePdfAnalysis(data);
  const sv = data._scoreDetail.subjectValues;
  for (const key of ['salePrice', 'pricePerSqft', 'heatingCooling', 'garageCarport', 'otherFeatures']) assert.equal(sv[key], '—');
  assert.notEqual(data.qualityScore, 100, 'An absent optional grid sale price is not an absent appraised value');
  assert.equal(data.flags.some(f => f.fieldKey === 'subjectHeatingCoolingConflict'), false);
});

function assertUnscored(data, pattern) {
  finalizePdfAnalysis(data);
  assert.equal(data.qualityScore, null);
  assert.equal(data.recommendation, 'review');
  assert.equal(data.assessment.status, 'insufficient-data');
  if (pattern) assert.match(JSON.stringify(data.assessment.issues), pattern);
}

test('subject price-rate contradiction fails without repairing source numbers', () => {
  for (const rate of ['200.00', '', 'unknown']) {
    const data = independentSubjectSources(); data.salesComparison.subjectPricePerSqft = rate;
    assertUnscored(data, /Subject grid sale price/);
    assert.equal(data.salesComparison.subjectPricePerSqft, rate);
    assert.equal(data.salesComparison.subjectSalePrice, '230000');
    assert.equal(data.qualityScore, null);
  }
});

test('source conflict note is not emitted for matching or unknown cooling states', () => {
  for (const value of ['No Air', 'Not specified']) {
    const data = independentSubjectSources(); data.siteAndImprovements.heatingCooling = value;
    finalizePdfAnalysis(data);
    assert.equal(data.flags.some(f => f.fieldKey === 'subjectHeatingCoolingConflict'), false);
  }
});

test('single and batch extraction preserve independent subject sources for finalization', async () => {
  const message = { content: [{ type: 'text', text: JSON.stringify(independentSubjectSources()) }] };
  const client = { messages: { create: async () => message }, beta: { messages: { batches: {
    results: async function* () { yield { custom_id: 'independent-sources', result: { type: 'succeeded', message } }; },
  } } } };
  const single = await analyzeAppraisalPdf('synthetic-base64', client);
  const batch = await getBatchResults('synthetic-batch', client);
  assert.equal(batch[0].ok, true);
  for (const data of [single, batch[0].data]) {
    finalizePdfAnalysis(data);
    assert.equal(data._scoreDetail.subjectValues.salePrice, '230000');
    assert.equal(data._scoreDetail.subjectValues.pricePerSqft, '230.00');
    assert.equal(data.siteAndImprovements.otherFeatures, 'Appliance hood');
  }
});

test('ambiguous numeric room descriptions block scoring without erasing source output', () => {
  for (const value of [0, '0', '0.00', '$0', '2', '-1000']) {
    const data = fixture();
    data.salesComparison.comps[0].roomsBelowGrade = value;
    assertUnscored(data, /Rooms Below Grade.*DESCRIPTION/);
    assert.equal(data.qualityScore, null);
    assert.equal(data._scoreDetail.score, null);
    assert.equal(data.salesComparison.comps[0].roomsBelowGrade, value);
  }
  const subject = fixture(); subject.siteAndImprovements.roomsBelowGrade = '0';
  assertUnscored(subject, /Subject Rooms Below Grade/);
});

test('blank room descriptions stay blank while explicit descriptions remain intact', () => {
  for (const value of ['', 'None', '1rr0br0.0ba0o']) {
    const data = fixture(); data.salesComparison.comps[0].roomsBelowGrade = value;
    finalizePdfAnalysis(data);
    assert.equal(data.salesComparison.comps[0].roomsBelowGrade, value);
    if (value === '') assert.equal(data.flags.some(f => f.comp === 1 && f.fieldKey === 'roomsBelowGrade'), false);
  }
});

test('single and batch API boundaries preserve ambiguous room descriptions as unscored review', async () => {
  const data = fixture(); data.salesComparison.comps[0].roomsBelowGrade = '0';
  const message = { content: [{ type: 'text', text: JSON.stringify(data) }] };
  const client = { messages: { create: async () => message }, beta: { messages: { batches: {
    results: async function* () { yield { custom_id: 'numeric-room-description', result: { type: 'succeeded', message } }; },
  } } } };
  assertUnscored(await analyzeAppraisalPdf('synthetic-base64', client), /Rooms Below Grade/);
  const results = await getBatchResults('synthetic-batch', client);
  assert.equal(results[0].ok, true);
  assertUnscored(results[0].data, /Rooms Below Grade/);
});
function withBlankColumns() {
  const data = fixture();
  data.salesComparison.comps.push({ compNumber: 5, page: '5', address: '', salePrice: '', grossLivingArea: '', pricePerSqft: '' },
    { compNumber: 6, page: '5', address: '', salePrice: '', grossLivingArea: '', pricePerSqft: '0.00',
      netAdjustment: '$0', netAdjustmentPct: '0.0%', grossAdjustmentPct: '0.0%', adjustedValue: 0 });
  return data;
}
test('unused blank columns and printed zero totals do not enter scoring', () => {
  const expected = finalizePdfAnalysis(fixture());
  const data = finalizePdfAnalysis(withBlankColumns());
  assert.deepEqual(data.salesComparison.comps.map(c => c.compNumber), [1, 2, 3]);
  assert.equal(data._pdfValidation.comparableCount, 3);
  assert.deepEqual(data._scoreDetail, expected._scoreDetail);
});
test('partially populated comparables are never removed to bypass verification', () => {
  for (const details of [{ address: 'Synthetic property' }, { salePrice: '100000' },
    { site: '1500 sf' }, { pricePerSqft: 'unknown' }, { adjustedValue: '1' }, { dateOfSale: 'Active' }]) {
    const data = withBlankColumns(); Object.assign(data.salesComparison.comps[3], details);
    assertUnscored(data);
    assert.equal(data.qualityScore, null);
    assert.equal(data.salesComparison.comps.some(c => c.compNumber === 5), true);
  }
});
test('all blank columns fail and genuine nonconsecutive comp numbers are preserved', () => {
  const data = withBlankColumns(); data.salesComparison.comps.splice(0, 3);
  assert.throws(() => validatePdfExtraction(data), /No comparable/);
  const valid = fixture(); valid.salesComparison.comps[2].compNumber = 6;
  assert.doesNotThrow(() => validatePdfExtraction(valid));
  assert.equal(valid.salesComparison.comps[2].compNumber, 6);
});
test('single and batch extraction both remove unused columns', async () => {
  const message = { content: [{ type: 'text', text: JSON.stringify(withBlankColumns()) }] };
  const client = { messages: { create: async () => message }, beta: { messages: { batches: {
    results: async function* () { yield { custom_id: 'blank-columns', result: { type: 'succeeded', message } }; },
  } } } };
  const single = await analyzeAppraisalPdf('synthetic-base64', client);
  assert.equal(single.salesComparison.comps.length, 3);
  const batch = await getBatchResults('synthetic-batch', client);
  assert.equal(batch[0].ok, true);
  assert.equal(batch[0].data.salesComparison.comps.length, 3);
});
test('accepts source-consistent GLA and preserves distinct Site values', () => {
  const data = fixture();
  assert.equal(validatePdfExtraction(data).comparableCount, 3);
  assert.equal(data.salesComparison.comps[0].grossLivingArea, '866 sq. ft.');
  assert.equal(data.salesComparison.comps[0].site, '1392 sf');
});
test('blocks Site-as-GLA before scoring and never infers a replacement', () => {
  const data = swapped();
  assertUnscored(data);
  assert.equal(data.qualityScore, null);
  assert.equal(data._scoreDetail.score, null);
  assert.equal(data.salesComparison.comps[0].grossLivingArea, '1392');
});
test('blocks inconsistent GLA even when it does not equal the Site field', () => {
  const data = fixture(); data.salesComparison.comps[0].grossLivingArea = '1200';
  assert.throws(() => validatePdfExtraction(data), /row 1.*conflicts/);
});
test('unreadable or missing independent rate is not silently accepted', () => {
  for (const value of ['', 'unknown', '106.24 to 108', '106sf24sf']) {
    const data = fixture(); data.salesComparison.comps[0].pricePerSqft = value;
    assert.throws(() => validatePdfExtraction(data), /source-reported price/);
  }
});
test('rounding of reported price per square foot does not reject valid data', () => {
  const data = fixture(); data.salesComparison.comps[0].pricePerSqft = '106';
  assert.doesNotThrow(() => validatePdfExtraction(data));
});
test('equal Site and GLA is allowed when corroborated', () => {
  const data = fixture(); data.salesComparison.comps[0].site = '866 sf';
  assert.doesNotThrow(() => validatePdfExtraction(data));
});
test('missing subject, missing comps and duplicate comp numbers block completion', () => {
  const data = fixture(); data.siteAndImprovements.grossLivingArea = '';
  assert.throws(() => validatePdfExtraction(data), /Subject gross living area/);
  data.siteAndImprovements.grossLivingArea = '879'; data.salesComparison.comps[1].compNumber = 1;
  assert.throws(() => validatePdfExtraction(data), /duplicate/);
  data.salesComparison.comps = [];
  assert.throws(() => validatePdfExtraction(data), /No comparable/);
});
test('23.6% produces the engine yellow flag and discards false model threshold claims', () => {
  const data = finalizePdfAnalysis(fixture());
  const flag = data.flags.find(f => f.comp === 3 && f.fieldKey === 'grossAdjustmentPct');
  assert.equal(flag.severity, 'yellow');
  assert.equal(data.qualitySummary, data._scoreDetail.scoreExplanation);
  assert.equal(data.qualitySummary.includes('23.6% exceeds 25%.'), false);
  assert.match(flag.explanation, /23\.6%/);
  assert.equal(data.flags.some(f => /23\.6% exceeds 25%/.test(f.message || '')), false);
  assert.deepEqual(data.flags.map(f => f.fieldKey), data._scoreDetail.flags.map(f => f.fieldKey));
});
test('corrected GLA avoids the false comp-1 flag and uses 1132 for comp-3 difference', () => {
  const data = finalizePdfAnalysis(fixture());
  assert.equal(data.flags.some(f => f.comp === 1 && f.fieldKey === 'grossLivingArea'), false);
  const flag = data.flags.find(f => f.comp === 3 && f.fieldKey === 'grossLivingArea');
  assert.match(flag.explanation, /29%/);
  assert.match(flag.explanation, /1132/);
});
test('active status remains visible without model-written review claims', () => {
  const data = fixture(); data.salesComparison.comps[0].dateOfSale = 'Active';
  finalizePdfAnalysis(data);
  assert.equal(data.flags.find(f => f.fieldKey === 'listingStatus').severity, 'high');
});
test('single PDF extraction returns contradictory output for unscored review', async () => {
  const client = { messages: { create: async () => ({ content: [{ type: 'text', text: JSON.stringify(swapped()) }] }) } };
  assertUnscored(await analyzeAppraisalPdf('synthetic-base64', client));
});
test('batch extraction preserves contradictory rows for unscored review and allows valid results', async () => {
  const client = { beta: { messages: { batches: { results: async function* () {
    for (const [id, data] of [['bad', swapped()], ['good', fixture()]]) yield {
      custom_id: id, result: { type: 'succeeded', message: { content: [{ type: 'text', text: JSON.stringify(data) }] } },
    };
  } } } } };
  const results = await getBatchResults('synthetic-batch', client);
  assert.equal(results[0].ok, true);
  assertUnscored(results[0].data, /conflicts/);
  assert.equal(results[1].ok, true);
});

test('refinance blank sale price and printed zero rate are not applicable', () => {
  for (const rate of ['0.00 sq. ft.', '$0.00/sf', '0.00', 0]) {
    const data = independentSubjectSources();
    data.subject = { assignmentType: 'Refinance Transaction' };
    data.salesComparison.subjectSalePrice = '';
    data.salesComparison.subjectPricePerSqft = rate;
    finalizePdfAnalysis(data);
    assert.notEqual(data.qualityScore, null);
    assert.equal(data._scoreDetail.subjectValues.salePrice, '—');
    assert.equal(data._scoreDetail.subjectValues.pricePerSqft, '—');
    assert.equal(data.salesComparison.subjectPricePerSqft, rate);
    assert.equal(data.salesComparison.subjectSalePrice, '');
    assert.equal(data._scoreDetail.flags.some(f => ['salePrice', 'pricePerSqft'].includes(f.fieldKey)), false);
  }
});

test('refinance exception does not hide malformed or contradictory subject fields', () => {
  for (const [assignmentType, price, rate] of [
    ['Purchase Transaction', '', '0.00'], ['', '', '0.00'],
    ['Refinance Transaction', '230000', '0.00'],
    ['Refinance Transaction', '', '230.00'],
    ['Refinance Transaction', '', 'unknown'],
    ['Refinance Transaction', 'unknown', '0.00'],
    ['Refinance Transaction', '230000', '200.00']
  ]) {
    const data = independentSubjectSources();
    data.subject = { assignmentType };
    data.salesComparison.subjectSalePrice = price;
    data.salesComparison.subjectPricePerSqft = rate;
    assertUnscored(data, /Subject grid sale price/);
  }
});
