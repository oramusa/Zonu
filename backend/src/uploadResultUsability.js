// Development-only charge eligibility. This is a conservative product
// coverage floor, not a GSE compliance determination, a risk score, or an
// appraisal quality decision. An unscored preliminary review can be useful.
// Missing/ambiguous extraction and unknown formats default to no charge.
const VERSION='upload-usability-v2';
const MIN_COMPARABLES=3; // product coverage floor, not three closed sales
const identityFields=['propertyAddress','city','state','zipCode'];
const decision=(usable,reason)=>({outcome:usable?'usable':'unusable',reason,version:VERSION});
const no=reason=>decision(false,reason);
const yes=()=>decision(true,'core_review_available');
const nonempty=v=>typeof v==='string' && !!v.trim();
const number=v=>v!==null&&v!==undefined&&v!==''&&/^\d+(?:\.\d+)?$/.test(String(v))&&Number.isFinite(Number(v));
const positive=v=>number(v)&&Number(v)>0;
const money=v=>v!==null&&v!==undefined&&/^-?\d{1,14}(?:\.\d{1,2})?$/.test(String(v));
const positiveMoney=v=>money(v)&&Number(v)>0;
const comparableFields=[['salePrice',positiveMoney],['netAdjustment',money],['adjustedValue',positiveMoney],['grossLivingArea',positive]];
const physical=e=>e?.status==='extracted'&&e.value!=null&&Number.isInteger(e.page)&&e.page>0&&
  Array.isArray(e.bbox)&&e.bbox.length===4&&e.bbox.every(Number.isFinite)&&
  e.bbox[0]>=0&&e.bbox[1]>=0&&e.bbox[2]>e.bbox[0]&&e.bbox[3]>e.bbox[1];
const same=(e,v)=>physical(e)&&v!=null&&String(e.value)===String(v);
const consensus=(e,v,validate)=>e?.status==='extracted'&&validate(e.value)&&String(e.value)===String(v)&&
  Array.isArray(e.evidence)&&e.evidence.length>0&&e.evidence.every(c=>same(c,v));

// These codes describe actual reported arithmetic differences; a finding
// does not disqualify a source-grounded review. A new/unknown extraction
// warning must be evaluated before the product charges for that output.
const supportedPdfIssues=new Set(['partial_coordinate_grid','adjusted_price_discrepancy',
  'net_adjustment_discrepancy','gross_adjustment_discrepancy','price_per_sqft_discrepancy']);

function pdf(result){
  const audit=result.extractionAudit, raw=audit?.evidence;
  if(audit?.method!=='local-pdfplumber'||audit.providerCalls!==0||raw?.providerCalls!==0)return no('unverified_extraction');
  if(raw.status==='ocr_needed'||audit.status==='ocr_needed')return no('ocr_required');
  if(!['extracted_for_review','review_required'].includes(raw.status)||audit.status!==raw.status)return no('unverified_extraction');
  if(!Array.isArray(raw.issues)||raw.issues.some(i=>!supportedPdfIssues.has(i?.code))||
      !Array.isArray(raw.ignoredPages)||raw.ignoredPages.length)return no('incomplete_source_coverage');
  if(!Array.isArray(raw.firstPageEvidence)||raw.firstPageEvidence.length!==1)return no('unverified_subject_identity');
  const first=raw.firstPageEvidence[0];
  const identity=identityFields.map(k=>first?.[k]);
  if(!identity.every(e=>physical(e)&&nonempty(e.value)&&e.page===identity[0].page))return no('unverified_subject_identity');
  if(!consensus(raw.subjectGla,result.siteAndImprovements?.grossLivingArea,positive)||
      !consensus(raw.appraisedValue,result.salesComparison?.appraisedValue,positiveMoney))return no('incomplete_subject_or_value');
  const comps=result.salesComparison?.comps;
  if(!Array.isArray(comps)||!Array.isArray(raw.comparables)||comps.length<MIN_COMPARABLES||
      raw.comparables.length!==comps.length)return no('incomplete_comparable_coverage');
  const sorted=[...raw.comparables].sort((a,b)=>a?.number-b?.number);
  for(let i=0;i<sorted.length;i++){
    const e=sorted[i], n=i+1;
    const matches=comps.filter(c=>c?.compNumber===n);
    if(e?.number!==n||matches.length!==1||!same(e.numberEvidence,n))return no('unverified_comparable_identity');
    const c=matches[0];
    if(c.page!==e.numberEvidence.page)return no('unverified_comparable_identity');
    for(const [field,validate] of comparableFields){
      const source=e.fields?.[field];
      if(!validate(c[field])||!same(source,c[field])||source.page!==c.page)return no('incomplete_comparable_coverage');
    }
  }
  return yes();
}

function uad(result){
  const evidence=result.uadBillingEvidence;
  if(result.reportMetadata?.reportFormat!=='3.6'||evidence?.valuationServiceCount!==1||evidence.subjectCount!==1)
    return no('unverified_subject_identity');
  const subject=result.subject;
  if(!['address','city','state','zip'].every(k=>nonempty(subject?.[k]))||
      !positive(result.siteAndImprovements?.grossLivingArea)||!positiveMoney(result.salesComparison?.appraisedValue))
    return no('incomplete_subject_or_value');
  const comps=result.salesComparison?.comps;
  if(!Array.isArray(comps)||comps.length<MIN_COMPARABLES||comps.length!==evidence.comparableCount)
    return no('incomplete_comparable_coverage');
  if(evidence.comparableOrdinalsVerified!==true)return no('unverified_comparable_identity');
  const paths=new Set();
  for(let i=0;i<comps.length;i++){
    const c=comps[i],e=c?.uadComparableEvidence;
    // Display/flag numbering must agree with explicit XML identity before charging.
    if(!e||c.compNumber!==i+1||e.ordinal!==c.compNumber||!/^VALUATION_ANALYSIS\/PROPERTIES\/PROPERTY\[[1-9][0-9]*\]$/.test(e.propertyPath)||paths.has(e.propertyPath))
      return no('unverified_comparable_identity');
    paths.add(e.propertyPath);
    if(!nonempty(c.address)||!positive(c.grossLivingArea)||!money(c.netAdjustment)||!positiveMoney(c.adjustedValue))
      return no('incomplete_comparable_coverage');
    if(e.listingStatus==='SettledSale'){
      if(e.currentSaleSelection!=='verified'||e.currentSaleCandidateCount!==1||!positiveMoney(e.currentSaleAmount)||String(e.currentSaleAmount)!==String(c.salePrice)||!nonempty(e.currentSaleDate)||e.currentSaleDate!==c.dateOfSale||typeof e.currentSalePath!=='string'||!e.currentSalePath.startsWith(e.propertyPath)||!/^\/SALES_HISTORIES\/SALES_HISTORY\[[1-9][0-9]*\]$/.test(e.currentSalePath.slice(e.propertyPath.length)))
        return no('unverified_transaction_amount');
    }else if(['Active','Pending'].includes(e.listingStatus)){
      if(!positiveMoney(e.listPrice)||e.currentSaleSelection!=='not_applicable'||e.currentSaleCandidateCount!==0||nonempty(c.salePrice))
        return no('unverified_transaction_amount');
    }else return no('unverified_transaction_status');
  }
  // A populated deterministic result with adverse appraisal or delivery
  // package findings is still a useful review. Never use risk/approval as
  // the billing criterion.
  return yes();
}

export function classifyUploadResult(result,ingestionPath){
  if(!result||typeof result!=='object')return no('missing_result');
  if(ingestionPath==='legacy-pdf')return pdf(result);
  if(['uad36-zip','bulk-uad36-zip'].includes(ingestionPath))return uad(result);
  return no('unsupported_ingestion');
}


/**
 * Source coverage is scoped to named fields, never a percentage of the PDF.
 * Do not derive charging from these counts. The classifier independently
 * considers report-level issues, uniqueness and complete core evidence.
 */
export function summarizeLocalPdfSourceCoverage(result){
  const audit=result?.extractionAudit,raw=audit?.evidence;
  if(audit?.method!=='local-pdfplumber'||audit.providerCalls!==0||raw?.providerCalls!==0||
      !['extracted_for_review','review_required'].includes(raw.status)||raw.status!==audit.status)return null;
  const first=Array.isArray(raw.firstPageEvidence)&&raw.firstPageEvidence.length===1?raw.firstPageEvidence[0]:null;
  const identities=identityFields.map(k=>first?.[k]);
  const slot=(field,verified)=>({field,status:verified?'source_supported':'not_verified'});
  const subject=identityFields.map((k,i)=>slot(k,physical(identities[i])&&nonempty(identities[i].value)&&identities[i].page===identities[0]?.page));
  subject.push(slot('grossLivingArea',consensus(raw.subjectGla,result.siteAndImprovements?.grossLivingArea,positive)));
  subject.push(slot('appraisedValue',consensus(raw.appraisedValue,result.salesComparison?.appraisedValue,positiveMoney)));
  const sources=Array.isArray(raw.comparables)?raw.comparables:[];
  const comps=Array.isArray(result.salesComparison?.comps)?result.salesComparison.comps:[];
  const count=Math.max(MIN_COMPARABLES,sources.length,comps.length);
  const groups=[{section:'subject',fields:subject}];
  for(let n=1;n<=count;n++){
    const e=sources.filter(x=>x?.number===n), c=comps.filter(x=>x?.compNumber===n);
    const identified=e.length===1&&c.length===1&&same(e[0].numberEvidence,n)&&e[0].numberEvidence.page===c[0].page;
    const fields=[slot('comparableIdentity',identified)];
    for(const [field,validate] of comparableFields){
      const source=e[0]?.fields?.[field],value=c[0]?.[field];
      fields.push(slot(field,identified&&validate(value)&&same(source,value)&&source.page===c[0].page));
    }
    groups.push({section:'comparable',number:n,fields});
  }
  const all=groups.flatMap(g=>g.fields);
  const supported=all.filter(f=>f.status==='source_supported').length;
  // These are only the additional fields returned by this parser, not all
  // applicable form fields. A missing/blank or ambiguous value is not a zero.
  const additional=first?Object.entries(first).filter(([k])=>!identityFields.includes(k)&&k!=='grossLivingArea')
    .map(([field,e])=>slot(field,physical(e)&&e.page===identities[0]?.page)):null;
  const additionalSupported=additional?.filter(f=>f.status==='source_supported').length;
  return {version:'local-pdf-source-coverage-v1',core:{supported,total:all.length,notVerified:all.length-supported,groups},
    otherFirstPageFields:additional?{supported:additionalSupported,total:additional.length,notVerified:additional.length-additionalSupported,fields:additional}:null,
    eligibility:pdf(result)};
}
