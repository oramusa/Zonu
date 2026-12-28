import { computeCompScore, FIELD_GROUPS } from './scoring.js';

// Preliminary local Form 1004 checks only. Never issue an overall or comp score
// until source completeness and narrative coverage have been validated.
export function evaluateLocalComparableFields(result) {
  const raw = result.extractionAudit?.evidence;
  const subject = result._scoreDetail?.subjectValues || {};
  const fields = FIELD_GROUPS.flatMap(g => g.fields);
  const allowed = new Set(['grossLivingArea', 'actualAge', 'site',
    'interiorQuality', 'exteriorQuality', 'interiorCondition', 'exteriorCondition',
    'netAdjustmentPct', 'grossAdjustmentPct']);
  const selected = fields.filter(f => allowed.has(f.key));
  const numeric = v => v != null && /^\d+(?:\.\d+)?$/.test(String(v)) && Number.isFinite(Number(v));
  const positive = v => numeric(v) && Number(v) > 0;
  const signed = v => v != null && /^-?\d+(?:\.\d+)?$/.test(String(v)) && Number.isFinite(Number(v));
  const rating = (v, prefix) => new RegExp('^' + prefix + '[1-6]$').test(String(v));
  function normalize(v) {
    const out = {};
    for (const key of ['grossLivingArea', 'site']) if (positive(v[key])) out[key] = String(v[key]);
    if (numeric(v.actualAge) && Number.isInteger(Number(v.actualAge))) out.actualAge = String(v.actualAge);
    if (rating(v.qualityOfConstruction, 'Q')) out.interiorQuality = out.exteriorQuality = v.qualityOfConstruction;
    if (rating(v.condition, 'C')) out.interiorCondition = out.exteriorCondition = v.condition;
    return out;
  }
  const sv = normalize(subject);
  const compScores = [];
  // Unknown issue types also block financial checks. Partial grid alone is
  // expected for coordinate extraction, but does not authorize full scoring.
  const financialReady = Array.isArray(raw?.issues) && raw.issues.length === 0;
  for (const comp of result.salesComparison?.comps || []) {
    const c = normalize(comp);
    if (financialReady && positive(comp.salePrice) && signed(comp.netAdjustment) &&
        positive(comp.adjustedValue) &&
        Math.abs(Number(comp.salePrice) + Number(comp.netAdjustment) - Number(comp.adjustedValue)) <= 5) {
      c.netAdjustmentPct = String(Number(comp.netAdjustment) / Number(comp.salePrice) * 100);
      if (numeric(comp.grossAdjustmentPct)) c.grossAdjustmentPct = String(comp.grossAdjustmentPct);
    }
    const checked = selected.filter(f => c[f.key] != null &&
      (f.key === 'netAdjustmentPct' || f.key === 'grossAdjustmentPct' || sv[f.key] != null));
    const evaluated = computeCompScore(c, sv, checked);
    const flags = evaluated.flags.map(f => ({
      ...f, comp: comp.compNumber, compAddress: comp.address,
      explanation: f.fieldKey.endsWith('AdjustmentPct')
        ? f.field + ': ' + f.compValue + '%; exceeds or meets an internal CompCheck review threshold.'
        : f.explanation,
      preliminary: true
    }));
    compScores.push({compNumber: comp.compNumber, score: null, flags,
      red: evaluated.red, yellow: evaluated.yellow, total: checked.length,
      evaluatedFields: checked.map(f => f.key),
      unevaluatedFields: fields.filter(f => !checked.some(k => k.key === f.key)).map(f => f.key)});
  }
  return {score: null, recommendation: 'review', subjectValues: subject,
    compScores, flags: compScores.flatMap(c => c.flags), preliminary: true};
}
