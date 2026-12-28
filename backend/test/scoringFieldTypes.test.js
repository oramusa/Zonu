import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeScore, diffLevelCompat, buildFieldExplanation } from '../src/scoring.js';

test('bathroom codes compare full and half counts without decimal percentages', () => {
  assert.equal(diffLevelCompat('1.1', '1.0', 'aboveGradeBaths'), 'minor');
  assert.equal(diffLevelCompat('1', '1.0', 'aboveGradeBaths'), 'none');
  assert.equal(diffLevelCompat('2.0', '1.2', 'aboveGradeBaths'), 'minor');
  assert.equal(diffLevelCompat('11', '1.1', 'aboveGradeBaths'), 'minor');
  const explanation = buildFieldExplanation('aboveGradeBaths', 'Bathrooms', '1.0', '1.1', 'minor');
  assert.match(explanation, /1 full \/ 0 half/);
  assert.match(explanation, /1 full \/ 1 half/);
  assert.doesNotMatch(explanation, /differs by.*%/);
  const ambiguous = buildFieldExplanation('aboveGradeBaths', 'Bathrooms', 'unknown', '1.1', 'minor');
  assert.match(ambiguous, /unknown/);
});

test('non-PDF inputs keep legacy appraisal and Improvements fallback values', () => {
  const result = { siteAndImprovements: { grossLivingArea: '1000', heatingCooling: 'Legacy HVAC',
    garage: 'Legacy garage', otherFeatures: 'Legacy feature' },
    salesComparison: { appraisedValue: '240000', comps: [{ compNumber: 1, salePrice: '230000' }] } };
  const sv = computeScore(result).subjectValues;
  assert.equal(sv.salePrice, '240000');
  assert.equal(sv.pricePerSqft, '$240/sf');
  assert.equal(sv.heatingCooling, 'Legacy HVAC');
  assert.equal(sv.garageCarport, 'Legacy garage');
  assert.equal(sv.otherFeatures, 'Legacy feature');
});

test('subject grid fields reach scoring without borrowed comparable references', () => {
  const result = { siteAndImprovements: {}, salesComparison: {
    subjectView: 'N;Trees;', subjectDesignStyle: 'DT1;Ranch',
    subjectDataSourceValue: 'Independent public records', subjectEffectiveDateSource: '02/03/2024',
    comps: [{ compNumber: 1, view: 'N;Trees;', designStyle: 'DT1;Ranch',
      dataSourceValue: 'Independent public records', effectiveDateSource: '02/03/2024' }],
  } };
  const sd = computeScore(result);
  assert.equal(sd.subjectValues.view, 'N;Trees;');
  assert.equal(sd.subjectValues.designStyle, 'DT1;Ranch');
  assert.equal(sd.subjectValues.dataSourceValue, 'Independent public records');
  assert.equal(sd.subjectValues.effectiveDateSource, '02/03/2024');
  delete result.salesComparison.subjectView;
  delete result.salesComparison.subjectDesignStyle;
  delete result.salesComparison.subjectDataSourceValue;
  delete result.salesComparison.subjectEffectiveDateSource;
  const missing = computeScore(result).subjectValues;
  for (const key of ['view', 'designStyle', 'dataSourceValue', 'effectiveDateSource']) assert.equal(missing[key], '—');
});

test('date and packed-code digits never become percentage quantities', () => {
  for (const [key, comp, subject] of [
    ['dateOfSale', 's04/22;c01/22', '01/03/2023'],
    ['effectiveDateSource', '12/04/2023', '01/03/2023'],
    ['basementFinished', '448sf224sfwo', 'Full Basement; Area 454 sf; Basement Finish 75%'],
    ['roomsBelowGrade', '1rr0br0.0ba0o', '2rr1br1.0ba0o'],
  ]) {
    assert.equal(diffLevelCompat(comp, subject, key), 'minor');
    const text = buildFieldExplanation(key, key, subject, comp, 'minor');
    assert.doesNotMatch(text, /differs by \d+%/);
    assert.ok(text.includes(comp));
  }
});
test('absence aliases for fireplaces match without suppressing real count differences', () => {
  for (const zero of ['0', 0, '0.0', 'None', 'No']) {
    assert.equal(diffLevelCompat('None', zero, 'fireplace'), 'none');
  }
  assert.equal(diffLevelCompat('1', 'None', 'fireplace'), 'minor');
});
test('actual age explanation uses existing absolute year thresholds', () => {
  assert.equal(diffLevelCompat('114', '83', 'actualAge'), 'major');
  assert.match(buildFieldExplanation('actualAge', 'Age', '83', '114', 'major'), /31 years/);
});
test('scalar price and GLA comparisons retain existing thresholds and real zero differences', () => {
  assert.equal(diffLevelCompat('1132 sq. ft.', '879', 'grossLivingArea'), 'major');
  assert.equal(diffLevelCompat('1049 sq. ft.', '879', 'grossLivingArea'), 'minor');
  assert.equal(diffLevelCompat('23.6%', '—', 'grossAdjustmentPct'), 'minor');
  assert.equal(diffLevelCompat('25%', '—', 'grossAdjustmentPct'), 'major');
  assert.equal(diffLevelCompat(0, '100000', 'salePrice'), 'major');
  assert.match(buildFieldExplanation('grossLivingArea', 'GLA', '879', '1132', 'major'), /29%/);
});
test('subject grid references replace unrelated neighborhood/effective-date baselines', () => {
  const input = { appraiser: { effectiveDate: '01/03/2023' }, marketConditions: { neighborhoodName: 'Synthetic district' },
    siteAndImprovements: { fireplace: 0, basement: 'Narrative basement', grossLivingArea: '879' },
    salesComparison: { appraisedValue: '100000', subjectLocation: 'N;Res;', subjectBasementFinished: '454sf340sfwo',
      subjectEffectiveDateSource: '12/04/2023', comps: [{ compNumber: 1, salePrice: '100000', grossLivingArea: '879', location: 'N;Res;',
        basementFinished: '454sf340sfwo', effectiveDateSource: '12/04/2023', fireplace: 'None' }] } };
  const score = computeScore(input);
  assert.equal(score.subjectValues.location, 'N;Res;');
  assert.equal(score.subjectValues.basementFinished, '454sf340sfwo');
  assert.equal(score.subjectValues.effectiveDateSource, '12/04/2023');
  assert.equal(score.flags.length, 0);
  delete input.salesComparison.subjectLocation; delete input.salesComparison.subjectEffectiveDateSource;
  const missing = computeScore(input);
  assert.equal(missing.subjectValues.location, '—');
  assert.equal(missing.subjectValues.effectiveDateSource, '—');
});


test('subject energy grid value takes precedence without overwriting independently extracted values', () => {
  const input = { siteAndImprovements: { grossLivingArea: '1000', energyEfficientItems: 'None' },
    salesComparison: { appraisedValue: '100000', subjectEnergyEfficientItems: 'Standard', comps: [
      { compNumber: 1, salePrice: '100000', grossLivingArea: '1000', energyEfficientItems: 'Standard' },
      { compNumber: 2, salePrice: '100000', grossLivingArea: '1000', energyEfficientItems: 'Solar panels' },
    ] } };
  const score = computeScore(input);
  assert.equal(score.subjectValues.energyEfficientItems, 'Standard');
  assert.equal(input.siteAndImprovements.energyEfficientItems, 'None');
  assert.equal(score.flags.filter(f => f.fieldKey === 'energyEfficientItems').length, 1);
  delete input.salesComparison.subjectEnergyEfficientItems;
  assert.equal(computeScore(input).subjectValues.energyEfficientItems, 'None');
});
