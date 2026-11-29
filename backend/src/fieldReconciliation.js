// Explicit evidence adapter boundary. No model calls or document content repair.
export const RECONCILIATION_VERSION = 'pdf-xml-fields-v1.1';
export const FIELD_MAPPING = Object.freeze({
  grossLivingArea: { path: 'siteAndImprovements.grossLivingArea', basis: 'subject-above-grade-finished-area', kind: 'area' },
  effectiveDate: { path: 'appraiser.effectiveDate', basis: 'appraisal-effective-date', kind: 'date' },
  finalValue: { path: 'salesComparison.appraisedValue', basis: 'final-opinion-of-market-value', kind: 'money' },
});
const missing = e => !e || e.value === null || e.value === undefined || e.value === '';
const get = (object, path) => path.split('.').reduce((o, k) => o?.[k], object);
function normalize(e, kind) {
  if (kind === 'date') {
    if (typeof e.value !== 'string') return null;
    const m = e.value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return null;
    const [y, month, day] = m.slice(1).map(Number);
    const d = new Date(Date.UTC(y, month - 1, day));
    return d.getUTCFullYear() === y && d.getUTCMonth() === month - 1 && d.getUTCDate() === day ? e.value : null;
  }
  let n = e.value;
  if (typeof n === 'string') {
    if (!/^\(?-?\$?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?\)?$/.test(n)) return null;
    if (n.startsWith('(') !== n.endsWith(')') || n.startsWith('(-')) return null;
    n = Number(n.replace(/[$,()]/g, '')) * (n.startsWith('(') ? -1 : 1);
  }
  if (typeof n !== 'number' || !Number.isFinite(n)) return null;
  if (kind === 'money') return e.unit === 'USD' ? n : null;
  return e.unit === 'ft2' ? n : e.unit === 'm2' ? n / 0.09290304 : null;
}
function supported(e, source) {
  return e.documentId && e.reportId && typeof e.rawValue === 'string' && e.rawValue.trim() &&
    e.methodVersion && e.method && (source === 'pdf' ? Number.isInteger(e.page) && e.page > 0 : typeof e.xmlPath === 'string' && e.xmlPath.startsWith('/')) &&
    e.evidenceStatus === 'source-located';
}
export function reconcileFields({ pdf = {}, xml = {} } = {}, parsed, { bindSource = 'pdf' } = {}) {
  if (!['pdf', 'xml'].includes(bindSource)) throw new Error('Unsupported scoring evidence source.');
  const fields = Object.entries(FIELD_MAPPING).map(([field, mapping]) => {
    const a = pdf[field], b = xml[field];
    const result = { field, status: null, pdf: a || null, xml: b || null, normalizedPdf: null, normalizedXml: null };
    const finish = (status, reason) => ({ ...result, status, reason });
    if (missing(a) && missing(b)) return finish('REVIEW_REQUIRED', 'Both source values are missing.');
    if (missing(a)) return finish('MISSING_PDF', 'PDF value is missing; zero is not missing.');
    if (missing(b)) return finish('MISSING_XML', 'XML value is missing; zero is not missing.');
    if (a.basis !== mapping.basis || b.basis !== mapping.basis || a.reportId !== b.reportId || a.applicability === 'not-applicable' || b.applicability === 'not-applicable') return finish('NOT_COMPARABLE', 'Report identity, field meaning or applicability is not equivalent.');
    if (!supported(a, 'pdf') || !supported(b, 'xml')) return finish('REVIEW_REQUIRED', 'Source location/method evidence is incomplete; confidence alone is insufficient.');
    const x = normalize(a, mapping.kind), y = normalize(b, mapping.kind);
    result.normalizedPdf = x; result.normalizedXml = y;
    if (x === null || y === null) return finish('REVIEW_REQUIRED', 'Unsupported value, unit or date format.');
    if (parsed) {
      const origin = bindSource === 'xml' ? b : a;
      const compared = bindSource === 'xml' ? y : x;
      const bound = normalize({ value: get(parsed, mapping.path), unit: mapping.kind === 'area' ? 'ft2' : origin.unit }, mapping.kind);
      const boundMatches = bound !== null && (mapping.kind === 'area' ? Math.abs(bound - compared) <= 0.000001 : bound === compared);
      if (!boundMatches) return finish('REVIEW_REQUIRED', 'Source evidence is not bound to the value used by scoring.');
    }
    const equal = mapping.kind === 'area' ? Math.abs(x - y) <= 0.000001 : x === y;
    return finish(equal ? 'VERIFIED' : 'MISMATCH', equal ? 'Cross-format agreement only; not independent factual or policy verification.' : 'Unresolved critical cross-format difference.');
  });
  for (const field of new Set([...Object.keys(pdf), ...Object.keys(xml)])) {
    if (!Object.hasOwn(FIELD_MAPPING, field)) fields.push({ field, status: 'NOT_COMPARABLE', reason: 'Unsupported field mapping.' });
  }
  return { version: RECONCILIATION_VERSION, fields, reviewRequired: fields.some(f => f.status !== 'VERIFIED'),
    notice: 'Cross-format agreement, extraction confidence, XML schema validation and policy compliance are separate assessments.' };
}
