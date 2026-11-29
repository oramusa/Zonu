export function FieldEvidence({ result }) {
  const review = result.fieldReconciliation;
  if (!review) return null;
  return <section aria-label="PDF XML evidence review" style={{ overflowWrap: 'anywhere', marginBottom: 18 }}>
    <h3>PDF/XML evidence review</h3>
    <p>{review.notice} Mapping: {review.version}.</p>
    <p>{review.reviewRequired ? 'Source review required; unresolved comparisons do not establish agreement.' : 'VERIFIED means cross-format agreement only.'}</p>
    {(review.fields || []).map((field, i) => <div key={i} style={{ breakInside: 'avoid', marginBottom: 12 }}>
      <strong>{field.field}: {field.status}</strong><p>{field.reason}</p>
      {['pdf', 'xml'].map(source => { const e = field[source]; return <p key={source}>
        {source.toUpperCase()}: {String(e?.value ?? 'missing')} {e?.unit || ''}; document {e?.documentId || 'unavailable'};
        {source === 'pdf' ? ` page ${e?.page ?? 'unavailable'}` : ` path ${e?.xmlPath || 'unavailable'}`}.
        Raw value: {e?.rawValue ?? 'unavailable'}. Method: {e?.method || 'unavailable'} / {e?.methodVersion || 'unavailable'}.
      </p>; })}
    </div>)}
  </section>;
}
