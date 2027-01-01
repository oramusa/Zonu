// The legacy form has one quality and one condition rating. Each is counted
// once, only when both mapped backend checks agree on assessed coverage.
export const LOCAL_CHECKS = [
  {key:'grossLivingArea',label:'Gross living area',fields:['grossLivingArea']},
  {key:'actualAge',label:'Actual age',fields:['actualAge']},
  {key:'site',label:'Site',fields:['site']},
  {key:'qualityOfConstruction',label:'Quality of construction',fields:['interiorQuality','exteriorQuality']},
  {key:'condition',label:'Condition',fields:['interiorCondition','exteriorCondition']},
  {key:'netAdjustmentPct',label:'Net adjustment %',fields:['netAdjustmentPct']},
  {key:'grossAdjustmentPct',label:'Gross adjustment %',fields:['grossAdjustmentPct']},
];

export function localComparableCoverage(result, comp) {
  const detail = result._scoreDetail;
  const comps = result.salesComparison?.comps;
  const scores = detail?.compScores;
  if (detail?.preliminary !== true || !Array.isArray(comps) ||
      !Array.isArray(scores) || comp?.compNumber == null ||
      comps.filter(c=>c.compNumber===comp.compNumber).length!==1) return null;
  const matches=scores.filter(s=>s.compNumber===comp.compNumber);
  if (matches.length!==1) return null;
  const score=matches[0];
  if (!Array.isArray(score.evaluatedFields) || !Array.isArray(score.unevaluatedFields) ||
      !Array.isArray(score.flags)) return null;
  const raw=result.extractionAudit?.evidence;
  const abstained=detail.abstentionReason ||
    (Array.isArray(raw?.firstPageEvidence) && raw.firstPageEvidence.length>1) ||
    (Array.isArray(raw?.issues) && raw.issues.some(i=>i?.code==='cross_page_subject_identity_unverified'));
  const states=Object.fromEntries(LOCAL_CHECKS.map(check=>{
    if (abstained || comp[check.key]==null || comp[check.key]==='' || comp[check.key]==='—' ||
        !check.fields.every(k=>score.evaluatedFields.includes(k) && !score.unevaluatedFields.includes(k)))
      return [check.key,'not-assessed'];
    const flags=score.flags.filter(f=>check.fields.includes(f.fieldKey));
    // Invalid or contradictory saved flag metadata must never look clear.
    if (flags.some(f=>f.preliminary!==true || !['red','yellow'].includes(f.severity)))
      return [check.key,'not-assessed'];
    return [check.key,flags.some(f=>f.severity==='red')?'major':flags.length?'minor':'checked'];
  }));
  return {states,checked:LOCAL_CHECKS.filter(check=>states[check.key]!=='not-assessed')};
}
