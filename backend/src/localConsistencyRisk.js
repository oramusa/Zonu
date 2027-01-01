// Internal consistency review only; not agency compliance or a risk score.
export function evaluateLocalConsistency(raw) {
  const findings = [];
  const multipleFirstPages = Array.isArray(raw?.firstPageEvidence) && raw.firstPageEvidence.length > 1;
  const seen = new Set();
  const verified = e => e?.status === 'extracted' && e.value != null &&
    Number.isInteger(e.page) && e.page > 0 &&
    Array.isArray(e.bbox) && e.bbox.length === 4 &&
    e.bbox.every(Number.isFinite) && e.bbox[0] >= 0 && e.bbox[1] >= 0 &&
    e.bbox[2] > e.bbox[0] && e.bbox[3] > e.bbox[1];
  function add(ruleId, field, evidence, explanation) {
    if (typeof field !== 'string' || evidence.length < 2 || !evidence.every(verified)) return;
    const key = JSON.stringify([ruleId, field, evidence.map(e => [e.page,e.bbox,e.value])]);
    if (seen.has(key)) return;
    seen.add(key);
    findings.push({ruleId, field, fieldKey:field, severity:'yellow',
      explanation, preliminary:true, policyBasis:'internal_consistency',
      evidence, pages:[...new Set(evidence.map(e=>e.page))]});
  }
  for (const c of raw?.improvementsChecks || []) {
    if (c?.status !== 'different' || c.policyBasis !== 'internal_consistency' ||
        !/^IMP-00[1-9]$|^IMP-01[01]$/.test(c.ruleId)) continue;
    const cells = Object.values(c.evidence || {});
    if (!cells.every(e=>e?.page === c.page)) continue;
    add(c.ruleId,c.field,cells,'Reported improvement fields are inconsistent; review source evidence.');
  }
  for (const c of raw?.siteAreaChecks || []) {
    if (c?.status !== 'different' || c.assumption ||
        !['siteAreaCrossPage','siteAreaDimensions'].includes(c.field)) continue;
    if (c.field === 'siteAreaCrossPage' && (multipleFirstPages || c.reportedEvidence?.page === c.comparisonEvidence?.page)) continue;
    add('SITE-CONSISTENCY',c.field,[c.reportedEvidence,c.comparisonEvidence],
      'Reported site areas differ; review source evidence and units.');
  }
  for (const c of raw?.crossPageChecks || []) {
    if (multipleFirstPages || c?.status !== 'different' || c.firstPage?.page === c.grid?.page) continue;
    if (c.field === 'contractPrice') {
      const assignment = raw?.firstPageEvidence?.[0]?.assignmentType;
      if (!verified(assignment) || assignment.value !== 'Purchase Transaction' || assignment.page !== c.firstPage?.page) continue;
    }
    if (!['propertyAddress','totalRooms','bedrooms','bathrooms','contractPrice','propertyRights','basementArea'].includes(c.field)) continue;
    add('CROSS-PAGE-CONSISTENCY',c.field,[{...c.firstPage,sourceRole:'Subject — first page'},{...c.grid,sourceRole:'Subject — sales comparison'}],
      'Reported values differ across form pages; review both sources.');
  }
  for (const c of raw?.certificationChecks || []) {
    if (c?.status !== 'different' || c.policyBasis !== 'internal_consistency') continue;
    if (['signatureBeforeEffectiveDate','licenseExpirationBeforeSignature'].includes(c.field)) {
      add('CERT-DATE-REVIEW',c.field,[c.certification,c.comparison],
        'Reported certification dates warrant review; this is not a license validity or compliance determination.');
      continue;
    }
    if (c.field !== 'appraisedValue' ||
        c.policyBasis !== 'internal_consistency' || c.certification?.page === c.comparison?.page) continue;
    add('CERT-VALUE-CONSISTENCY',c.field,[c.certification,c.comparison],
      'Certification and reconciliation values differ; review both sources.');
  }
  return {preliminary:true,score:null,findings};
}
