import { validateRiskThresholds } from './localRiskProfile.js';
import { computeCompScore, FIELD_GROUPS, diffLevelCompat, buildFieldExplanation } from './scoring.js';

// Preliminary local Form 1004 checks only. Never issue an overall or comp score
// until source completeness and narrative coverage have been validated.
export function evaluateLocalComparableFields(result, overrides = {}) {
  const thresholds = validateRiskThresholds(overrides);
  const profileKey = key => /Quality$/.test(key) ? 'quality' : /Condition$/.test(key) ? 'condition' : key;
  function measure(c, s, key) {
    if (key.endsWith('AdjustmentPct')) return Math.abs(Number(c));
    if (key === 'actualAge') return Math.abs(Number(c) - Number(s));
    if (['quality','condition'].includes(profileKey(key))) return Math.abs(Number(c.slice(1)) - Number(s.slice(1)));
    return Math.abs(Number(c) - Number(s)) / Number(s) * 100;
  }
  const options = {
    evaluateField(c,s,key) {
      const t = thresholds[profileKey(key)];
      if (!t) return diffLevelCompat(c,s,key);
      const n = measure(c,s,key);
      return n >= t.major ? 'major' : n >= t.minor ? 'minor' : 'none';
    },
    explainField(key,label,s,c,level) {
      const t = thresholds[profileKey(key)];
      if (!t) return buildFieldExplanation(key,label,s,c,level);
      const unit = key === 'actualAge' ? ' years' : ['quality','condition'].includes(profileKey(key)) ? ' rating steps' : '%';
      return label + ': ' + Number(measure(c,s,key).toFixed(4)) + unit + '; internal review thresholds: yellow ' + t.minor + unit + ', red ' + t.major + unit + '.';
    }
  };
  const raw = result.extractionAudit?.evidence;
  const subject = result._scoreDetail?.subjectValues || {};
  const multipleFirstPages = (Array.isArray(raw?.firstPageEvidence) && raw.firstPageEvidence.length > 1) ||
    (Array.isArray(raw?.issues) && raw.issues.some(i => i?.code === 'cross_page_subject_identity_unverified'));
  const fields = FIELD_GROUPS.flatMap(g => g.fields);
  const allowed = new Set(['grossLivingArea', 'actualAge', 'site',
    'interiorQuality', 'exteriorQuality', 'interiorCondition', 'exteriorCondition',
    'netAdjustmentPct', 'grossAdjustmentPct']);
  const selected = fields.filter(f => allowed.has(f.key));
  const numeric = v => v != null && /^\d+(?:\.\d+)?$/.test(String(v)) && Number.isFinite(Number(v));
  const positive = v => numeric(v) && Number(v) > 0;
  const signed = v => v != null && /^-?\d+(?:\.\d+)?$/.test(String(v)) && Number.isFinite(Number(v));
  // Exact cent arithmetic avoids floating-point tolerances silently accepting
  // a wrong adjusted price. Parser money fields have at most two decimals.
  function cents(v) {
    const m = /^(-?)(\d{1,14})(?:\.(\d{1,2}))?$/.exec(String(v));
    if (!m) return null;
    const n = BigInt(m[2]) * 100n + BigInt((m[3] || '').padEnd(2,'0'));
    return m[1] ? -n : n;
  }
  function grossTenths(v) {
    const m = /^(\d{1,14})(?:\.(\d)0*)?$/.exec(String(v));
    return m ? BigInt(m[1]) * 10n + BigInt(m[2] || '0') : null;
  }
  const abs = n => n < 0n ? -n : n;
  const roundedTenths = (amount, sale) => (amount * 2000n + sale) / (sale * 2n);
  const rating = (v, prefix) => new RegExp('^' + prefix + '[1-6]$').test(String(v));
  function normalize(v) {
    const out = {};
    for (const key of ['grossLivingArea', 'site']) if (positive(v[key])) out[key] = String(v[key]);
    if (numeric(v.actualAge) && Number.isInteger(Number(v.actualAge))) out.actualAge = String(v.actualAge);
    if (rating(v.qualityOfConstruction, 'Q')) out.interiorQuality = out.exteriorQuality = v.qualityOfConstruction;
    if (rating(v.condition, 'C')) out.interiorCondition = out.exteriorCondition = v.condition;
    return out;
  }
  // Require matching extracted evidence with a physical source location.
  const matches = (e,v) => v != null && e?.status === 'extracted' &&
    String(e.value) === String(v) && Number.isInteger(e.page) && e.page > 0 &&
    Array.isArray(e.bbox) && e.bbox.length === 4 && e.bbox.every(Number.isFinite) &&
    e.bbox[0] >= 0 && e.bbox[1] >= 0 && e.bbox[2] > e.bbox[0] && e.bbox[3] > e.bbox[1];
  const descriptions = {site:'site',actualAge:'actualAge',qualityOfConstruction:'quality',condition:'condition'};
  function verifiedValues(v, evidence, subjectMode = false) {
    // A comparable's extracted header and field must identify the same
    // physical page. Never attach another page's value to its column.
    const header = evidence?.numberEvidence;
    const page = header?.page ?? v.page;
    const belongs = e => subjectMode || ((page == null || e?.page === page) &&
      (header == null || (matches(header,v.compNumber) && (v.page == null || v.page === header.page))));
    const out = {};
    const gla = subjectMode ? raw?.subjectGla : evidence?.fields?.grossLivingArea;
    const glaVerified = subjectMode && Array.isArray(gla?.evidence)
      ? gla.status === 'extracted' && String(gla.value) === String(v.grossLivingArea) &&
        gla.evidence.length > 0 && gla.evidence.every(e => matches(e,v.grossLivingArea))
      : matches(gla,v.grossLivingArea) && belongs(gla);
    if (glaVerified)
      out.grossLivingArea = v.grossLivingArea;
    for (const [key,source] of Object.entries(descriptions)) {
      const cells = subjectMode ? (raw?.subjectDescriptionEvidence || []).map(d=>d[source]).filter(e=>e != null) : [evidence?.descriptions?.[source]];
      if (cells.length && cells.every(e=>matches(e,v[key]) && belongs(e))) out[key] = v[key];
    }
    return out;
  }
  // Preserve the exact checked cells on each finding. A reviewer should not
  // have to infer which comparable, page, or value triggered a threshold.
  function sourceCells(key, source, compNumber) {
    const cell = (role, field, evidence) => ({
      role, field, ...(role === 'comparable' ? {compNumber} : {}),
      value: evidence.value, raw: evidence.raw ?? null,
      page: evidence.page, bbox: [...evidence.bbox], status: evidence.status
    });
    if (key === 'netAdjustmentPct' || key === 'grossAdjustmentPct') {
      const fields = ['salePrice','netAdjustment','adjustedValue'].map(k=>cell('comparable', k, source.fields[k]));
      if (key === 'grossAdjustmentPct') fields.push(cell('comparable', key, source.grossAdjustmentPercent));
      return fields;
    }
    if (key === 'grossLivingArea') {
      const gla = raw.subjectGla;
      const cells = Array.isArray(gla.evidence) ? gla.evidence : [gla];
      return [...cells.map(e=>cell('subject', key, e)), cell('comparable', key,source.fields[key])];
    }
    const descKey = profileKey(key) === 'quality' ? 'quality' :
      profileKey(key) === 'condition' ? 'condition' : descriptions[key];
    return [
      ...raw.subjectDescriptionEvidence.map(d=>d[descKey]).filter(e=>e != null).map(e=>cell('subject',descKey,e)),
      cell('comparable',descKey,source.descriptions[descKey])
    ];
  }
  const sv = normalize(verifiedValues(subject,null,true));
  // A disputed subject lot size is not a reliable comparison denominator.
  if (Array.isArray(raw?.siteAreaChecks) && raw.siteAreaChecks.some(c =>
    c?.field === 'siteAreaCrossPage' && c.status === 'different' && !c.assumption &&
    matches(c.reportedEvidence,c.reportedEvidence?.value) &&
    matches(c.comparisonEvidence,c.comparisonEvidence?.value) &&
    c.reportedEvidence.page !== c.comparisonEvidence.page)) delete sv.site;
  const compScores = [];
  // Unknown issue types also block financial checks. Partial grid alone is
  // expected for coordinate extraction, but does not authorize full scoring.
  const financialReady = Array.isArray(raw?.issues) && raw.issues.length === 0;
  function reconciledPartialGrid(source, comp) {
    const rows = source?.adjustments;
    const net = source?.fields?.netAdjustment;
    if (!Array.isArray(raw?.issues) || !raw.issues.length ||
        !raw.issues.every(i => i.code === 'partial_coordinate_grid' && Number.isInteger(i.page)) ||
        !raw.issues.some(i => i.page === net?.page) ||
        !Array.isArray(rows) || rows.length < 19 || !matches(net,comp.netAdjustment) ||
        !matches(source.grossAdjustmentPercent,comp.grossAdjustmentPct) ||
        !positive(comp.salePrice) || !numeric(comp.grossAdjustmentPct)) return false;
    const labels = rows.map(r=>String(r.label).toLowerCase()).join('|');
    if (!['financing','date of sale','location','leasehold','site','view','design','quality','actual age','condition','above grade','room count','gross living area','basement','rooms below grade','functional utility','heating','energy efficient','garage','porch'].every(k=>labels.includes(k))) return false;
    const sale = cents(comp.salePrice), netCents = cents(comp.netAdjustment);
    const printed = grossTenths(comp.grossAdjustmentPct);
    if (sale === null || sale <= 0n || netCents === null || printed === null ||
        source.grossAdjustmentPercent.page !== net.page) return false;
    let sum=0n, gross=0n, prev=null;
    for (const r of rows) {
      const b=r.bbox;
      if (r.page!==net.page || !Array.isArray(b) || b.length!==4 || !b.every(Number.isFinite) ||
          b[2]<=b[0] || b[3]<=b[1] || (prev && (Math.abs(b[0]-prev[0])>0.5 ||
          Math.abs(b[2]-prev[2])>0.5 || Math.abs(b[1]-prev[3])>0.5))) return false;
      if (r.status==='extracted' && signed(r.value) && matches(r,r.value)) {
        const amount = cents(r.value);
        if (amount === null) return false;
        sum += amount; gross += abs(amount);
      } else if (!(r.status==='missing' && r.value===null && r.raw==='')) return false;
      prev=b;
    }
    return Math.abs(prev[3]-net.bbox[1])<=8 && Math.abs(prev[2]-net.bbox[2])<=3 &&
      sum === netCents && roundedTenths(gross,sale) === printed;
  }
  for (const comp of result.salesComparison?.comps || []) {
    const sources = (raw?.comparables || []).filter(e => e.number === comp.compNumber);
    const unique = sources.length === 1 && (result.salesComparison?.comps || []).filter(e=>e.compNumber === comp.compNumber).length === 1;
    const source = unique ? sources[0] : null;
    const c = normalize(verifiedValues(comp,source));
    const sale = cents(comp.salePrice), net = cents(comp.netAdjustment), adjusted = cents(comp.adjustedValue);
    const financialKeys = ['salePrice','netAdjustment','adjustedValue'];
    const sourcePage = source?.fields?.salePrice?.page;
    const samePage = unique && financialKeys.every(k=>matches(source.fields?.[k],comp[k]) &&
      source.fields[k].page === sourcePage) &&
      (source.numberEvidence == null || (matches(source.numberEvidence,comp.compNumber) && source.numberEvidence.page === sourcePage)) &&
      (comp.page == null || comp.page === sourcePage);
    if (samePage && (financialReady || reconciledPartialGrid(source,comp)) &&
        sale !== null && sale > 0n && net !== null && adjusted !== null &&
        adjusted > 0n && sale + net === adjusted) {
      const gross = grossTenths(comp.grossAdjustmentPct);
      const grossVerified = gross !== null && matches(source.grossAdjustmentPercent,comp.grossAdjustmentPct) &&
        source.grossAdjustmentPercent.page === sourcePage;
      // The gross total cannot be smaller than absolute net, even after
      // rounding the printed percentage to the nearest tenth.
      if (!grossVerified || gross >= roundedTenths(abs(net),sale)) {
        c.netAdjustmentPct = String(Number(net) / Number(sale) * 100);
        if (grossVerified) c.grossAdjustmentPct = String(comp.grossAdjustmentPct);
      }
    }
    const checked = multipleFirstPages ? [] : selected.filter(f => c[f.key] != null &&
      (f.key === 'netAdjustmentPct' || f.key === 'grossAdjustmentPct' || sv[f.key] != null));
    const evaluated = computeCompScore(c, sv, checked, options);
    const flags = evaluated.flags.filter(f => checked.some(k=>k.key===f.fieldKey) && !['exteriorQuality','exteriorCondition'].includes(f.fieldKey)).map(f => ({
      ...f, comp: comp.compNumber, compAddress: comp.address,
      field: f.fieldKey === 'interiorQuality' ? 'Quality of Construction' : f.fieldKey === 'interiorCondition' ? 'Condition' : f.field,
      points: ['interiorQuality','interiorCondition'].includes(f.fieldKey) ? f.points + (evaluated.flags.find(other => other.fieldKey === f.fieldKey.replace('interior','exterior'))?.points || 0) : f.points,
      explanation: f.explanation.replace(/^Interior Quality:/,'Quality of Construction:').replace(/^Interior Condition:/,'Condition:'),
      preliminary: true, policyBasis: 'internal_review_threshold',
      fieldEvidence: sourceCells(f.fieldKey, source, comp.compNumber)
    }));
    compScores.push({compNumber: comp.compNumber, score: null, flags,
      red: flags.filter(f=>f.severity==='red').length, yellow: flags.filter(f=>f.severity==='yellow').length, total: checked.filter(f=>!['exteriorQuality','exteriorCondition'].includes(f.key)).length,
      evaluatedFields: checked.map(f => f.key),
      unevaluatedFields: fields.filter(f => !checked.some(k => k.key === f.key)).map(f => f.key)});
  }
  return {score: null, recommendation: 'review', subjectValues: subject,
    compScores, flags: compScores.flatMap(c => c.flags), preliminary: true,
    ...(multipleFirstPages ? {abstentionReason:'multiple_first_page_records'} : {}),
    riskProfile: {version: 1, thresholds}};
}
