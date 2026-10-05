const box = { padding: 16, marginBottom: 18, border: '1px solid #D8DEE7', borderRadius: 8, background: '#fff', color: '#0F1B2E' };

export function PolicyContextForm({ value, onChange }) {
  function set(key, next) { onChange({ ...value, [key]: next }); }
  const choices = [
    ['gse', 'Applicable GSE', [['', 'Unknown / other investor'], ['fannieMae', 'Fannie Mae'], ['freddieMac', 'Freddie Mac']]],
    ['reportFormat', 'PDF report standard (ZIP detected separately)', [['', 'Unknown'], ['2.6', 'UAD 2.6'], ['3.6', 'UAD 3.6']]],
    ['submissionType', 'Submission type', [['', 'Unknown'], ['new', 'New submission'], ['resubmission', 'Resubmission / revision']]],
    ['originalReportFormat', 'Original report standard', [['', 'Unknown'], ['2.6', 'UAD 2.6'], ['3.6', 'UAD 3.6']]],
  ];
  return <details style={box}>
    <summary style={{ cursor: 'pointer', fontWeight: 600 }}>Optional UCDP policy context</summary>
    <p>Enter verified workflow information. The exception belongs to the direct GSE Seller, not the appraiser or AMC. Unknown information produces an undetermined review.</p>
    <p>These details apply to uploads from Single Upload, including every ZIP selected together. Use separate uploads when contexts differ. Bulk and Batch Mode do not inherit these details.</p>
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
      {choices.map(([key, label, options]) => <label key={key}>{label}<select style={{ display: 'block', width: '100%', padding: 8 }} value={value[key] || ''} onChange={e => set(key, e.target.value)}>{options.map(([v, text]) => <option key={v} value={v}>{text}</option>)}</select></label>)}
      {[['investor', 'Investor / direct Seller workflow', 'text'], ['loanProgram', 'Loan program', 'text'], ['currentSubmissionDate', 'Current / planned UCDP submission date', 'date'], ['initialSubmissionDate', 'Initial UCDP submission date', 'date'], ['documentFileId', 'Current Document File Identifier', 'text'], ['originalDocumentFileId', 'Original Document File Identifier', 'text']].map(([key, label, type]) => <label key={key}>{label}<input type={type} maxLength={200} style={{ display: 'block', width: '100%', padding: 8, boxSizing: 'border-box' }} value={value[key] || ''} onChange={e => set(key, e.target.value)} /></label>)}
      {['fannieMae', 'freddieMac'].map(gse => <label key={gse}>{gse === 'fannieMae' ? 'Fannie Mae' : 'Freddie Mac'} direct Seller exception<select style={{ display: 'block', width: '100%', padding: 8 }} value={value.sellerExceptions?.[gse] || 'unknown'} onChange={e => set('sellerExceptions', { ...value.sellerExceptions, [gse]: e.target.value })}><option value="unknown">Unknown</option><option value="none">No applicable exception</option><option value="approved">Confirmed applicable exception</option></select></label>)}
    </div>
  </details>;
}

export function PolicyReviewPanel({ result, print = false }) {
  const review = result.complianceReview;
  if (!review) return null;
  const findings = [...(review.findings || []), ...(review.propertyFindings || []), ...(review.packageFindings || [])];
  return <section aria-label="UCDP policy review" style={box}>
    <h3 style={{ marginTop: 0 }}>UCDP policy review: {review.status}</h3>
    <p>Separate from the AppraisalIQ risk score. Phase: {review.phase}. This review covers transition format rules and selected source consistency checks; it does not certify GSE or loan-program compliance.</p>
    {review.consequence && <p><strong>{review.consequence.tool}: expected GSE score {review.consequence.expectedGseRiskScore}.</strong> Value representations-and-warranties relief is unavailable in this reduced-functionality period.</p>}
    <ul>{findings.map((finding, index) => <li key={index} style={{ marginBottom: 8 }}>{finding.message}{finding.evidence?.length > 0 && <details open={print || undefined}><summary>Supporting source fields</summary><ul>{finding.evidence.map((e, i) => <li key={i}>{e.source}: {String(e.value ?? 'not established')}</li>)}</ul></details>}</li>)}</ul>
    <p>{result.analysisAudit?.notice}</p>
    <details open={print || undefined}><summary>Analysis provenance</summary><p>Processed: {result.analysisAudit?.processedAt}. Policy: {review.version}. Extraction: {result.analysisAudit?.extraction?.method}. {result.analysisAudit?.extraction?.model || ''}</p><p style={{ overflowWrap: 'anywhere' }}>Scoring source: {result.analysisAudit?.scoringSourceSha256}</p></details>
  </section>;
}
