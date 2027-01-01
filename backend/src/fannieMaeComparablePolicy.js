// Advisory, evidence-bound review of selected legacy Form 1004 requirements.
// Source version is deliberately pinned; this is not a global compliance score.
const ADJUSTMENTS = 'https://selling-guide.fanniemae.com/sel/b4-1.3-09/adjustments-comparable-sales';
const COMPARABLES = 'https://selling-guide.fanniemae.com/sel/b4-1.3-08/comparable-sales';
const SALES_APPROACH = 'https://selling-guide.fanniemae.com/sel/b4-1.3-07/sales-comparison-approach-section-appraisal-report';
const UAD_STATUS = 'https://singlefamily.fanniemae.com/media/21731/display#page=38';
const EFFECTIVE_REFERENCE = '2025-06-04';

function bounded(cell) {
  return Number.isInteger(cell?.page) && cell.page > 0 && Array.isArray(cell.bbox) &&
    cell.bbox.length === 4 && cell.bbox.every(Number.isFinite) &&
    cell.bbox[0] >= 0 && cell.bbox[1] >= 0 && cell.bbox[2] > cell.bbox[0] && cell.bbox[3] > cell.bbox[1];
}
function physical(cell) {
  return cell?.status==='extracted' && cell.value!=null && bounded(cell);
}
function cents(value) {
  const m = /^(-?)(\d{1,14})(?:\.(\d{1,2}))?$/.exec(String(value));
  if (!m) return null;
  const n = BigInt(m[2])*100n + BigInt((m[3]||'').padEnd(2,'0'));
  return m[1] ? -n : n;
}
function money(n) {
  return (n/100n).toString()+'.'+(n%100n).toString().padStart(2,'0');
}
function cell(field,e,compNumber) {
  return {field,value:e.value,page:e.page,bbox:[...e.bbox],raw:e.raw??null,
    ...(compNumber==null?{}:{compNumber})};
}
function rule(code,label,section,source,status,message,extra={}) {
  return {code,label,section,source,status,message,...extra};
}

// UAD 2.6 Appendix D, v1.5. Only complete reported status syntax, not
// inferred closing from sale price, contract date, or adjustment arithmetic.
function saleStatus(e, page) {
  if (!physical(e) || e.page!==page || typeof e.value!=='string' ||
      typeof e.raw!=='string' || e.raw.trim()!==e.value.trim()) return 'unknown';
  const value=e.value.trim();
  const month='(?:0[1-9]|1[0-2])/\\d{2}';
  if (new RegExp('^s'+month+';\\s*(?:c'+month+'|Unk)$').test(value)) return 'closed';
  if (value==='Active' || new RegExp('^[cew]'+month+'$').test(value)) return 'nonclosed';
  return 'unknown';
}
function closedCount(numbered) {
  let reportedClosed=0, reportedNonclosed=0, unverified=0;
  const evidence=[];
  for (const comp of numbered) {
    const date=comp.descriptions?.saleDate;
    const status=saleStatus(date,comp.numberEvidence.page);
    if (status==='unknown') { unverified++; continue; }
    if (status==='closed') reportedClosed++; else reportedNonclosed++;
    evidence.push({...cell('Reported Date of Sale/Time',date,comp.number),format:'text'});
  }
  const status=reportedClosed>=3?'observed_minimum':
    reportedClosed+unverified<3?'review_required':'not_assessed';
  const message=status==='observed_minimum'?
    'At least three entries report settled-sale status. Distinct transaction identity, eligibility, transaction chronology and exceptions still require review. This is not a compliance determination.':
    status==='review_required'?
    'Fewer than three reported closed entries are supported by the extracted status fields. Review source completeness, eligibility and applicable project exceptions before reaching a conclusion.':
    'Unverified transaction statuses could change the reported closed count. Do not infer settlement from price or an incomplete date.';
  return rule('FN-CLOSED-COMPS','Minimum closed comparable sales','B4-1.3-08',COMPARABLES,status,message,
    {reportedClosed,reportedNonclosed,unverified,evidence,formatSource:UAD_STATUS});
}


// Effective date is taken only from a uniquely identified certification
// whose complete subject address matches the independent first-page fields.
function effectiveDate(raw, context) {
  const certs=raw.certificationEvidence;
  if (!Array.isArray(certs) || certs.length!==1) return null;
  const cert=certs[0], fields=cert.fields||{}, date=fields.effectiveDate;
  const parts=['propertyAddress','city','state','zipCode'].map(k=>raw.firstPageEvidence[0][k]);
  const address=fields.subjectAddress;
  const normalize=v=>String(v).toUpperCase().replace(/,/g,' ').replace(/\s+/g,' ').trim();
  if (!physical(date)||!physical(address)||date.page!==cert.page||address.page!==cert.page||
      !parts.every(p=>physical(p)&&p.page===parts[0].page&&p.page!==cert.page)||
      normalize(address.value)!==normalize(parts.map(p=>p.value).join(' '))) return null;
  const m=/^(20\d{2})-(\d{2})-(\d{2})$/.exec(String(date.value));
  const printed=/^(\d{1,2})\/(\d{1,2})\/(20\d{2})$/.exec(String(date.raw));
  if (!m||!printed||+m[1]!==+printed[3]||+m[2]!==+printed[1]||+m[3]!==+printed[2]) return null;
  const parsed=new Date(date.value+'T00:00:00Z');
  if (Number.isNaN(+parsed)||parsed.toISOString().slice(0,10)!==date.value||date.value>context.currentSubmissionDate) return null;
  return {date,year:+m[1],month:+m[2]};
}
function comparableAge(raw,numbered,context) {
  const effective=effectiveDate(raw,context);
  if (!effective) return null;
  let older=0,recent=0,unverified=0,nonclosed=0;
  const source=[{...cell('Appraisal effective date',effective.date),format:'text'}];
  for(const comp of numbered){
    const e=comp.descriptions?.saleDate;
    const status=saleStatus(e,comp.numberEvidence.page);
    if(status==='nonclosed'){nonclosed++;continue;}
    if(status!=='closed'){unverified++;continue;}
    const m=/^s(\d{2})\/(\d{2});/.exec(e.value.trim());
    const monthDiff=(effective.year-(2000+(+m[2])))*12+effective.month-(+m[1]);
    // The century and exact day are not printed; do not infer a prior
    // century, resolve the 12-month boundary, or assume same-month closure.
    if(monthDiff>12){older++;source.push({...cell('Reported settlement status (older than 12 months)',e,comp.number),format:'text'});}
    else if(monthDiff>0&&monthDiff<12){recent++;source.push({...cell('Reported settlement status (within 12 months)',e,comp.number),format:'text'});}
    else{unverified++;source.push({...cell('Reported settlement status (chronology unverified)',e,comp.number),format:'text'});}
  }
  const status=older?'review_required':unverified||!recent?'not_assessed':'observed_recent';
  const message=older?'At least one reported settled sale is more than 12 calendar months before the matched appraisal effective date. Review the appraiser’s rationale; older sales may be appropriate. Narrative sufficiency has not been assessed.':
    status==='observed_recent'?'Recognized reported settled sales fall within the recent-sale window at month precision. Narrative, transaction eligibility and overall compliance are not assessed.':
    'At least one settlement date or its chronology is unverified, or no closed date is available. The exact day is not reported; the boundary month is not classified.';
  return rule('FN-COMP-AGE','Age of comparable sales','B4-1.3-08',COMPARABLES,status,message,
    {effectiveDate:effective.date.value,older,recent,unverified,nonclosed,evidence:source,formatSource:UAD_STATUS});
}


// Reported distance syntax only: no map calculation, maximum allowable
// distance or inference about market comparability from distance alone.
function proximityReview(numbered) {
  let complete=0,missingDirection=0,unverified=0;
  const evidence=[];
  for(const comp of numbered){
    const e=comp.descriptions?.proximity;
    if(!physical(e)||e.page!==comp.numberEvidence.page||typeof e.value!=='string'||
        typeof e.raw!=='string'||e.value.trim()!==e.raw.trim()){unverified++;continue;}
    const m=/^(\d{1,6}(?:\.\d{1,6})?)\s+(?:miles?|mi\.?)(?:\s+(N|NE|E|SE|S|SW|W|NW))?$/i.exec(e.value.trim());
    if(!m||Number(m[1])<=0){unverified++;continue;}
    if(m[2]) complete++; else missingDirection++;
    evidence.push({...cell('Reported proximity to subject',e,comp.number),format:'text'});
  }
  const status=missingDirection?'review_required':unverified?'not_assessed':'observed_proximity';
  const message=missingDirection?'At least one positive reported distance lacks a directional indicator in the extracted field. Review the original and any applicable context. Actual straight-line distance has not been verified.':
    status==='observed_proximity'?'Reported distances include compass directions. Actual straight-line distance, market similarity and location adjustments are not verified.':
    'At least one distance or direction is unverified. No distance limit or location-based eligibility is inferred.';
  return rule('FN-PROXIMITY','Comparable proximity reporting','B4-1.3-08',COMPARABLES,status,message,
    {complete,missingDirection,unverified,evidence});
}


// Only source fields for explicitly reported settled sales are assessed.
// Presence of two names is not proof of independent verification.
function verificationReview(numbered) {
  let reported=0,review=0,unverified=0,nonclosed=0;
  const evidence=[];
  for(const comp of numbered){
    const status=saleStatus(comp.descriptions?.saleDate,comp.numberEvidence.page);
    if(status==='nonclosed'){nonclosed++;continue;}
    if(status!=='closed'){unverified++;continue;}
    const fields=[['Reported data source',comp.descriptions?.dataSource],['Reported verification source',comp.descriptions?.verificationSource]];
    let unknown=false,requiresReview=false;
    for(const [field,e] of fields){
      if(!bounded(e)||e.page!==comp.numberEvidence.page){unknown=true;continue;}
      if(e.status==='missing'&&e.value==null&&e.raw===''){
        requiresReview=true;
        evidence.push({...cell(field,{...e,value:'(blank)'},comp.number),format:'text'});
        continue;
      }
      if(!physical(e)||typeof e.raw!=='string'||typeof e.value!=='string'||e.raw.trim()!==e.value.trim()||!e.value.trim()){
        unknown=true;continue;
      }
      const normalized=e.value.trim().toLowerCase().replace(/\s+/g,' ').replace(/[.]$/,'');
      if(/^(?:n\/a|na|unknown|unk|none|not available|-)$/.test(normalized)||
        (field==='Reported data source'&&normalized==='public records')) requiresReview=true;
      evidence.push({...cell(field,e,comp.number),format:'text'});
    }
    if(requiresReview) review++;
    else if(unknown) unverified++;
    else reported++;
  }
  const status=review?'review_required':unverified||!reported?'not_assessed':'observed_sources';
  const message=review?'At least one reported settled-sale entry has a blank, placeholder or nonspecific data-source field. Review the original and verification details. Source independence, reliability and sufficiency have not been verified.':
    status==='observed_sources'?'Both source fields are populated for recognized settled entries. Specificity beyond the checked placeholders, reliability, independence and sufficiency are not established.':
    'At least one closed status or source field is unverified, or no settled entry was established. Missing extraction is not a reported blank.';
  return rule('FN-SOURCES','Comparable data and verification sources','B4-1.3-07',SALES_APPROACH,status,message,
    {reportedSources:reported,sourceReview:review,unverified,nonclosed,evidence});
}

// UAD 3.6 Selling Guide supplement, pinned to the December 2026 edition.
const UAD36_REFERENCE='2026-12-09';
const UAD36_COMPARABLES='https://singlefamily.fanniemae.com/media/42571/display#page=109';

function evaluateUad36ComparablePolicy(parsed, context) {
  const applicable=context.gse==='fannieMae' && context.reportFormat==='3.6' &&
    typeof context.currentSubmissionDate==='string' && context.currentSubmissionDate>=UAD36_REFERENCE;
  const base={version:'fannie-mae-uad36-comparables-2026-12-09-v1',sourceDate:UAD36_REFERENCE,
    coverage:'uad36-xml',applicability:applicable?'selected':'unconfirmed',
    scoringImpact:'none',advisoryOnly:true,humanReviewRequired:true};
  const closed=(status,message,extra={})=>rule('FN-CLOSED-COMPS','Minimum closed comparable sales',
    'SB4-1.3-08',UAD36_COMPARABLES,status,message,extra);
  const rules=[closed('not_assessed','Confirm the selected Fannie Mae workflow and applicable reference date. Generally three closed comparables are required, subject to exceptions. Listings are supporting data only.')];
  const comps=parsed.salesComparison?.comps;
  if (applicable) {
    const evidence=Array.isArray(comps)?comps.map(c=>c.uadComparableEvidence).sort((a,b)=>(a?.ordinal??0)-(b?.ordinal??0)):[];
    const valid=evidence.length>0 && evidence.every((e,i)=>e?.ordinal===i+1 && /^VALUATION_ANALYSIS\/PROPERTIES\/PROPERTY\[[1-9][0-9]*\]$/.test(e.propertyPath))
      && new Set(evidence.map(e=>e.propertyPath)).size===evidence.length;
    if (!valid) {
      rules[0]=closed('not_assessed','Explicit XML comparable ordinals or source identities are missing or ambiguous. Do not infer the closed count from array order.');
    } else {
      let reportedClosed=0,reportedNonclosed=0,unverified=0;
      const sources=[];
      for(const e of evidence){
        if(e.listingStatus==='SettledSale') reportedClosed++;
        else if(['Active','Pending'].includes(e.listingStatus)) reportedNonclosed++;
        else {unverified++;continue;}
        sources.push({compNumber:e.ordinal,field:'Reported listing status',value:e.listingStatus,format:'text',
          xmlPath:e.propertyPath+'/LISTING_INFORMATIONS/LISTING_INFORMATION/LISTING_INFORMATION_DETAIL/ListingStatusType'});
        sources.push({compNumber:e.ordinal,field:'Reported comparable ordinal',value:String(e.ordinal),format:'text',
          xmlPath:e.propertyPath+'/COMPARABLE/COMPARABLE_DETAIL/PropertyOrdinalNumber'});
      }
      const status=unverified?'not_assessed':reportedClosed>=3?'observed_minimum':'review_required';
      rules[0]=closed(status,status==='observed_minimum'?
        'At least three entries explicitly report SettledSale status. Listings are excluded. Distinct transactions, actual settlement, eligibility, and project exceptions are not independently verified. This is not a compliance determination.':
        status==='review_required'?'Fewer than three entries report settled sales. Check report completeness, eligibility and applicable project exceptions before reaching a conclusion.':
        'One or more listing statuses are missing, ambiguous or unsupported. The closed count is not assessed.',
        {reportedClosed,reportedNonclosed,unverified,evidence:sources});
    }
  }
  for(const [code,label] of [
    ['FN-COMP-AGE','Age of comparable sales'],['FN-PROXIMITY','Comparable proximity reporting'],
    ['FN-SOURCES','Comparable data and verification sources'],['FN-ADJUSTMENTS','Net and gross adjustments'],
    ['FN-SCA-RANGE','Indicated sales comparison value range']]){
    rules.push(rule(code,label,'UAD 3.6 supplement', 'https://singlefamily.fanniemae.com/media/42571/display',
      'not_assessed','This XML rule has not been implemented or independently verified. No legacy PDF rule is applied.'));
  }
  return {...base,rules};
}

export function evaluateFannieMaeComparablePolicy(parsed,context,{ingestionPath='legacy-pdf'}={}) {
  if (context.programProfile==='fha' || (context.gse && context.gse!=='fannieMae')) return null;
  if (ingestionPath.includes('uad36-zip') && parsed.reportMetadata?.reportFormat==='3.6') return evaluateUad36ComparablePolicy(parsed,context);
  const raw=parsed.extractionAudit?.evidence;
  const local=parsed.extractionAudit?.method==='local-pdfplumber';
  if (!local) return null;
  const applicable=context.gse==='fannieMae' && context.reportFormat==='2.6' &&
    typeof context.currentSubmissionDate==='string' && context.currentSubmissionDate>=EFFECTIVE_REFERENCE;
  const base={version:'fannie-mae-legacy-comparables-2025-06-04-v5',sourceDate:EFFECTIVE_REFERENCE,
    applicability:applicable?'selected':'unconfirmed',scoringImpact:'none',advisoryOnly:true,humanReviewRequired:true};
  const unassessed=(reason)=>rule('FN-SCA-RANGE','Indicated sales comparison value range','B4-1.3-09',ADJUSTMENTS,'not_assessed',reason);
  const rules=[
    rule('FN-ADJUSTMENTS','Net and gross adjustments','B4-1.3-09',ADJUSTMENTS,'information',
      'Fannie Mae sets no fixed net or gross adjustment percentage limit. Review market support; internal threshold flags are not policy violations.'),
    rule('FN-CLOSED-COMPS','Minimum closed comparable sales','B4-1.3-08',COMPARABLES,'not_assessed',
      'Generally at least three closed comparables are required, subject to applicable exceptions. Closed-sale status and exceptions have not been verified. Listings do not count toward the minimum.'),
    rule('FN-COMP-AGE','Age of comparable sales','B4-1.3-08',COMPARABLES,'not_assessed',
      'Prefer sales closed within 12 months of the appraisal effective date; older sales can be appropriate with explanation. Effective date, chronology and supporting commentary have not been verified.'),
    rule('FN-PROXIMITY','Comparable proximity reporting','B4-1.3-08',COMPARABLES,'not_assessed',
      'Reported straight-line distance in miles and direction require verified source evidence. No maximum distance or market similarity is inferred.'),
    rule('FN-SOURCES','Comparable data and verification sources','B4-1.3-07',SALES_APPROACH,'not_assessed',
      'Specific data and verification sources are required for comparable sales. Source reliability and independent verification require human review.'),
  ];
  if (!applicable) {
    rules.push(unassessed('Confirm Fannie Mae, legacy UAD 2.6, and the applicable submission date before applying this policy reference.'));
    return {...base,rules};
  }
  const comps=raw?.comparables;
  const issues=raw?.issues;
  // Missing grids, ambiguous identity, duplicate numbering, arithmetic errors
  // and other unresolved extraction issues prevent declaring a complete range.
  if (!Array.isArray(raw?.firstPageEvidence) || raw.firstPageEvidence.length!==1 ||
      !Array.isArray(comps) || comps.length<3 || !Array.isArray(issues) ||
      issues.some(i=>i?.code!=='partial_coordinate_grid') ||
      !Array.isArray(raw.ignoredPages) || raw.ignoredPages.length) {
    rules.push(unassessed('Complete report identity and comparable price evidence have not been established.'));
    return {...base,rules};
  }
  const numbered=[...comps].sort((a,b)=>a.number-b.number);
  if (!numbered.every((c,i)=>c.number===i+1 && physical(c.numberEvidence) &&
      c.numberEvidence.value===c.number)) {
    rules.push(unassessed('Comparable numbering or source identity is incomplete or ambiguous.'));
    return {...base,rules};
  }
  rules[1]=closedCount(numbered);
  rules[2]=comparableAge(raw,numbered,context)||rules[2];
  rules[3]=proximityReview(numbered);
  rules[4]=verificationReview(numbered);
  const indicated=raw.indicatedSalesComparisonValue;
  const amount=cents(indicated?.value);
  if (indicated?.status!=='extracted' || amount===null || amount<=0n ||
      !Array.isArray(indicated.evidence) || !indicated.evidence.length ||
      !indicated.evidence.every(e=>physical(e)&&cents(e.value)===amount&&
        numbered.some(c=>c.numberEvidence.page===e.page))) {
    rules.push(unassessed('The indicated Sales Comparison Approach value is not independently verified. The final appraised value is not a substitute.'));
    return {...base,rules};
  }
  const prices=[];
  for (const comp of numbered) {
    const fields=comp.fields||{};
    const sale=cents(fields.salePrice?.value),net=cents(fields.netAdjustment?.value),adjusted=cents(fields.adjustedValue?.value);
    if (!['salePrice','netAdjustment','adjustedValue'].every(k=>physical(fields[k])&&fields[k].page===comp.numberEvidence.page) ||
        sale===null || sale<=0n || net===null || adjusted===null || adjusted<=0n || sale+net!==adjusted) {
      rules.push(unassessed('At least one reported comparable adjusted value lacks reliable same-page arithmetic evidence.'));
      return {...base,rules};
    }
    prices.push({adjusted,evidence:cell('Adjusted sale price',fields.adjustedValue,comp.number)});
  }
  const lo=prices.reduce((a,b)=>a.adjusted<b.adjusted?a:b);
  const hi=prices.reduce((a,b)=>a.adjusted>b.adjusted?a:b);
  const outside=amount<lo.adjusted || amount>hi.adjusted;
  rules.push(rule('FN-SCA-RANGE','Indicated sales comparison value range','B4-1.3-09',ADJUSTMENTS,
    outside?'review_required':'observed_in_range',
    outside?'The indicated value is outside the range of the verified reported adjusted comparable prices. Review the original report and applicable policy.':
      'The indicated value is within the observed range of verified reported adjusted comparable prices. Closed-sale eligibility and overall compliance are not established.',
    {indicatedValue:money(amount),minimum:money(lo.adjusted),maximum:money(hi.adjusted),
      evidence:[...indicated.evidence.map(e=>cell('Indicated sales comparison value',e)),...prices.map(p=>p.evidence)]}));
  return {...base,rules};
}
