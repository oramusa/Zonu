export default function AssessmentNotice({ result }) {
  const assessment = result.assessment || result._scoreDetail?.assessment;
  if (assessment?.status !== 'insufficient-data') return null;
  return <section aria-label="Insufficient data" style={{ padding: 14, border: '1px solid #d97706', marginBottom: 18 }}>
    <strong>Insufficient data — source review required</strong>
    <p>No risk score or approval/rejection conclusion was produced.</p>
    <ul>{assessment.issues.map((issue, index) => <li key={index}>{issue.field}: {issue.reason}</li>)}</ul>
  </section>;
}
