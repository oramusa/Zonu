import { FieldEvidence } from './FieldEvidence';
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

export function PolicyReviewPanel({ result, print = false }) {
  const review = result.complianceReview;
  if (!review) return <FieldEvidence result={result} />;
  const findings = [...(review.findings || []), ...(review.propertyFindings || []), ...(review.packageFindings || [])];
  const portal = review.portal || 'UCDP';
  return <><FieldEvidence result={result} /><section aria-label={`${portal} policy review`} style={box}>
    <h3 style={{ marginTop: 0 }}>{portal} policy review: {review.status}</h3>
    <p>Separate from the AppraisalIQ risk score. Phase: {review.phase}. This review covers format rules and selected source consistency checks; it does not certify investor or loan-program compliance.</p>
    {portal === 'UCDP' && <p><strong>Context source:</strong> Seller exception status and submission history are user-supplied and not independently verified by AppraisalIQ or UCDP. The appraiser or AMC cannot authorize a Seller exception.</p>}
    {portal === 'FHA EAD' && <p>FHA mandatory adoption date: {review.mandatoryAdoptionDate || 'Not announced in the verified policy profile'}. Case history is supplied by the user; this is not an independently verified EAD record.</p>}
    {review.consequence && <p><strong>{review.consequence.tool}: expected GSE score {review.consequence.expectedGseRiskScore}.</strong> Value representations-and-warranties relief is unavailable in this reduced-functionality period.</p>}
    <ul>{findings.map((finding, index) => <li key={index} style={{ marginBottom: 8 }}>{finding.message}{finding.evidence?.length > 0 && <details open={print || undefined}><summary>Supporting source fields</summary><ul>{finding.evidence.map((e, i) => <li key={i}>{e.source}: {String(e.value ?? 'not established')}</li>)}</ul></details>}</li>)}</ul>
    <p>{result.analysisAudit?.notice}</p>
    <details open={print || undefined}><summary>Analysis provenance</summary><p>Processed: {result.analysisAudit?.processedAt}. Policy: {review.version}. Extraction: {result.analysisAudit?.extraction?.method}. {result.analysisAudit?.extraction?.model || ''}</p><p style={{ overflowWrap: 'anywhere' }}>Scoring source: {result.analysisAudit?.scoringSourceSha256}</p></details>
  </section></>;
}
