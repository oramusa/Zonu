const box = { padding: 16, marginBottom: 18, border: '1px solid #D8DEE7', borderRadius: 8, background: '#fff', color: '#0F1B2E' };

export function PolicyContextForm({ value, onChange }) {
  function set(key, next) { onChange({ ...value, [key]: next }); }
  const isFha = value.programProfile === 'fha';
  const choices = [
    ['gse', 'Applicable GSE', [['', 'Unknown / other investor'], ['fannieMae', 'Fannie Mae'], ['freddieMac', 'Freddie Mac']]],
    ['reportFormat', 'PDF report standard (ZIP detected separately)', [['', 'Unknown'], ['2.6', 'UAD 2.6'], ['3.6', 'UAD 3.6']]],
    ['submissionType', 'Submission type', [['', 'Unknown'], ['new', 'New submission'], ['resubmission', 'Resubmission / revision']]],
    ['originalReportFormat', 'Original report standard', [['', 'Unknown'], ['2.6', 'UAD 2.6'], ['3.6', 'UAD 3.6']]],
  ].filter(([key]) => !isFha || key !== 'gse');
  return <details style={box}>
    <summary style={{ cursor: 'pointer', fontWeight: 600 }}>Optional appraisal submission policy context</summary>
    <p>{isFha ? 'FHA uses EAD and case-level format continuity. The GSE mandate and Seller exceptions do not apply to this FHA workflow.' : 'Enter the workflow information supplied to you. AppraisalIQ does not independently verify it. The exception belongs to the direct GSE Seller, not the appraiser or AMC. Unknown information produces an undetermined review.'}</p>
    <p>These details apply to uploads from Single Upload, including every ZIP selected together. Use separate uploads when contexts differ. Bulk and Batch Mode do not inherit these details.</p>
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
      <label>Submission program<select style={{ display: 'block', width: '100%', padding: 8 }} value={value.programProfile || 'gse'} onChange={e => onChange({ ...value, programProfile: e.target.value, gse: null, loanProgram: '', originalReportFormat: '', fhaCaseNumber: '', originalFhaCaseNumber: '', fhaLoanProgram: null })}><option value="gse">GSE / other investor review</option><option value="fha">FHA EAD</option></select></label>
      {isFha && <label>FHA loan program<select style={{ display: 'block', width: '100%', padding: 8 }} value={value.fhaLoanProgram || ''} onChange={e => onChange({ ...value, fhaLoanProgram: e.target.value, loanProgram: e.target.value === 'hecm' ? 'FHA HECM' : e.target.value === 'titleII' ? 'FHA Title II' : 'FHA' })}><option value="">Unknown</option><option value="titleII">Title II forward mortgage</option><option value="hecm">HECM</option></select></label>}
      {isFha && [['fhaCaseNumber', 'Current FHA case number'], ['originalFhaCaseNumber', 'Original FHA case number (subsequent submission)']].map(([key, label]) => <label key={key}>{label}<input maxLength={200} style={{ display: 'block', width: '100%', padding: 8, boxSizing: 'border-box' }} value={value[key] || ''} onChange={e => set(key, e.target.value)} /></label>)}
      {choices.map(([key, label, options]) => <label key={key}>{label}<select style={{ display: 'block', width: '100%', padding: 8 }} value={value[key] || ''} onChange={e => set(key, e.target.value)}>{options.map(([v, text]) => <option key={v} value={v}>{text}</option>)}</select></label>)}
      {[['investor', 'Investor / mortgagee workflow', 'text'], ['loanProgram', 'Loan program', 'text'], ['currentSubmissionDate', `Current / planned ${isFha ? 'EAD' : 'UCDP'} submission date`, 'date'], ['initialSubmissionDate', `Initial ${isFha ? 'EAD' : 'UCDP'} submission date`, 'date'], ['documentFileId', 'Current Document File Identifier', 'text'], ['originalDocumentFileId', 'Original Document File Identifier', 'text']].filter(([key]) => !isFha || !['loanProgram', 'documentFileId', 'originalDocumentFileId'].includes(key)).map(([key, label, type]) => <label key={key}>{label}<input type={type} maxLength={200} style={{ display: 'block', width: '100%', padding: 8, boxSizing: 'border-box' }} value={value[key] || ''} onChange={e => set(key, e.target.value)} /></label>)}
      {!isFha && ['fannieMae', 'freddieMac'].map(gse => <label key={gse}>{gse === 'fannieMae' ? 'Fannie Mae' : 'Freddie Mac'} direct Seller exception<select style={{ display: 'block', width: '100%', padding: 8 }} value={value.sellerExceptions?.[gse] || 'unknown'} onChange={e => set('sellerExceptions', { ...value.sellerExceptions, [gse]: e.target.value })}><option value="unknown">Unknown</option><option value="none">No applicable exception</option><option value="approved">Confirmed applicable exception</option></select></label>)}
    </div>
  </details>;
}

const comparableStatuses = {review_required:'Review required',observed_in_range:'Observed within range',observed_minimum:'Reported minimum observed',observed_recent:'Observed recent sales',observed_proximity:'Reported distance and direction observed',observed_sources:'Reported source fields observed',not_assessed:'Not assessed',information:'Policy reference'};
function reportedMoney(value) {
  const match=/^(\d+)(?:\.(\d{1,2}))?$/.exec(String(value));
  return match ? '$'+match[1].replace(/\B(?=(\d{3})+(?!\d))/g,',')+'.'+(match[2]||'').padEnd(2,'0') : 'Unavailable';
}

export function FannieMaeComparableReviewPanel({review,print=false}) {
  if (!review) return null;
  return <section aria-label="Fannie Mae comparable policy review" style={box}>
    <h3 style={{marginTop:0}}>Fannie Mae Policy Review — Comparable Sales</h3>
    <p style={{fontSize:12}}>Selling Guide reference: {review.sourceDate}. {review.coverage==='uad36-xml'?'UAD 3.6 XML reported status only; other comparable rules not assessed.':'Selected legacy Form 1004 rules only.'} {review.applicability==='selected'?'Fannie Mae context supplied by user.':'Applicable Fannie Mae workflow not confirmed.'} Separate from internal risk indicators and data consistency. No compliance certification or loan decision.</p>
    {(review.rules||[]).map(rule=><div key={rule.code} style={{borderTop:'1px solid #D8DEE7',padding:'10px 0',breakInside:'avoid'}} data-fannie-rule={rule.code}>
      <strong>{rule.label}</strong> <span style={{fontSize:12,color:rule.status==='review_required'?'#92400e':'#475569'}}>· {comparableStatuses[rule.status]||'Not assessed'}</span>
      <p style={{margin:'4px 0',fontSize:13}}>{rule.message}</p>
      {rule.indicatedValue!=null && <div style={{fontSize:13}}>
        <div>Indicated Sales Comparison Approach value: <strong>{reportedMoney(rule.indicatedValue)}</strong></div>
        <div>Verified reported adjusted range: <strong>{reportedMoney(rule.minimum)} to {reportedMoney(rule.maximum)}</strong></div>
      </div>}
      {rule.reportedClosed!=null && <div style={{fontSize:13}}>Reported closed: <strong>{rule.reportedClosed}</strong> · Non-closed: {rule.reportedNonclosed} · Unverified: {rule.unverified}</div>}
      {rule.effectiveDate && <div style={{fontSize:13}}>Appraisal effective date: <strong>{rule.effectiveDate}</strong> · Older than 12 months: {rule.older} · Recent: {rule.recent} · Unverified: {rule.unverified}</div>}
      {rule.complete!=null && <div style={{fontSize:13}}>Distance and direction: <strong>{rule.complete}</strong> · Missing direction: {rule.missingDirection} · Unverified: {rule.unverified}</div>}
      {rule.reportedSources!=null && <div style={{fontSize:13}}>Both source fields reported: <strong>{rule.reportedSources}</strong> · Review: {rule.sourceReview} · Unverified: {rule.unverified}</div>}
      <a href={rule.source} style={{fontSize:12}}>{rule.section} — Fannie Mae Selling Guide</a>
      {rule.formatSource && <> · <a href={rule.formatSource} style={{fontSize:12}}>UAD Date of Sale/Time format</a></>}
      {!!rule.evidence?.length && <details open={print||undefined}><summary style={{fontSize:12,cursor:'pointer'}}>Supporting source fields</summary>
        <ul style={{fontSize:12}}>{rule.evidence.map((e,i)=><li key={i}>{e.compNumber!=null?'Comp #'+e.compNumber+' · ':''}{e.field}: {e.format==='text'?String(e.value):reportedMoney(e.value)} · {e.xmlPath?'XML: '+e.xmlPath:'Page '+e.page}{Array.isArray(e.bbox)?' · Bounds: '+e.bbox.map(n=>Number(n).toFixed(2)).join(', '):''}</li>)}</ul>
      </details>}
    </div>)}
  </section>;
}

export function PolicyReviewPanel({ result, print = false }) {
  const review = result.complianceReview;
  if (!review) return null;
  const findings = [...(review.findings || []), ...(review.propertyFindings || []), ...(review.packageFindings || [])];
  const portal = review.portal || 'UCDP';
  return <><section aria-label={`${portal} policy review`} style={box}>
    <h3 style={{ marginTop: 0 }}>{portal} policy review: {review.status}</h3>
    <p>Separate from the AppraisalIQ risk score. Phase: {review.phase}. This review covers format rules and selected source consistency checks; it does not certify investor or loan-program compliance.</p>
    {portal === 'UCDP' && <p><strong>Context source:</strong> Seller exception status and submission history are user-supplied and not independently verified by AppraisalIQ or UCDP. The appraiser or AMC cannot authorize a Seller exception.</p>}
    {portal === 'FHA EAD' && <p>FHA mandatory adoption date: {review.mandatoryAdoptionDate || 'Not announced in the verified policy profile'}. Case history is supplied by the user; this is not an independently verified EAD record.</p>}
    {review.consequence && <p><strong>{review.consequence.tool}: expected GSE score {review.consequence.expectedGseRiskScore}.</strong> Value representations-and-warranties relief is unavailable in this reduced-functionality period.</p>}
    <ul>{findings.map((finding, index) => <li key={index} style={{ marginBottom: 8 }}>{finding.message}{finding.evidence?.length > 0 && <details open={print || undefined}><summary>Supporting source fields</summary><ul>{finding.evidence.map((e, i) => <li key={i}>{e.source}: {String(e.value ?? 'not established')}</li>)}</ul></details>}</li>)}</ul>
    <p>{result.analysisAudit?.notice}</p>
    <details open={print || undefined}><summary>Analysis provenance</summary><p>Processed: {result.analysisAudit?.processedAt}. Policy: {review.version}. Extraction: {result.analysisAudit?.extraction?.method}. {result.analysisAudit?.extraction?.model || ''}</p><p style={{ overflowWrap: 'anywhere' }}>Scoring source: {result.analysisAudit?.scoringSourceSha256}</p></details>
  </section><FannieMaeComparableReviewPanel review={review.fannieMaeComparableReview} print={print} /></>;
}
